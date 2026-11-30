import { markPending, publicNote, importedNote, mergeSync } from './sync.js';
import { normalizeRichContent, normalizeAnchor } from './rich-content.js';

export const NOTES_KEY = 'mindnote.notes';
export const SETTINGS_KEY = 'mindnote.settings';
export const ACCOUNT_KEY = 'mindnote.account';
export const MAX_TEXT_LENGTH = 100_000;
export const DEFAULT_SETTINGS = Object.freeze({
  defaultDestination: 'local',
  telegram: Object.freeze({ botToken: '', chatId: '' }),
});

export class UserError extends Error {}

export function safeUrl(value) {
  try {
    const url = new URL(String(value || ''));
    if (!['http:', 'https:'].includes(url.protocol)) return '';
    // Never save credentials embedded in a source URL.
    url.username = '';
    url.password = '';
    return url.href;
  } catch { return ''; }
}

function limitedText(value, max, label) {
  const text = String(value ?? '').replace(/\r\n?/g, '\n').trim();
  if (text.length > max) throw new UserError(`${label} quá dài (tối đa ${max.toLocaleString('vi-VN')} ký tự).`);
  return text;
}

export function normalizeTags(value = []) {
  const values = Array.isArray(value) ? value : String(value).split(',');
  const tags = [...new Set(values.map(tag => String(tag).trim().replace(/^#+/, '')).filter(Boolean))];
  if (tags.length > 20 || tags.some(tag => tag.length > 40)) {
    throw new UserError('Dùng tối đa 20 nhãn, mỗi nhãn không quá 40 ký tự.');
  }
  return tags;
}

export function createNote(input, { now = new Date().toISOString(), id = crypto.randomUUID() } = {}) {
  const text = limitedText(input.text, MAX_TEXT_LENGTH, 'Đoạn văn bản');
  if (!text) throw new UserError('Hãy bôi đen một đoạn văn bản hoặc nhập ghi chú trước khi lưu.');
  const url = safeUrl(input.url);
  let content, anchor;
  try { content = normalizeRichContent(input.content); anchor = normalizeAnchor(input.anchor); }
  catch (error) { throw new UserError(error.message); }
  return {
    id, text,
    ...(content ? { content } : {}), ...(anchor && url ? { anchor } : {}),
    title: limitedText(input.title || (url ? new URL(url).hostname : 'Ghi chú nhanh'), 1000, 'Tiêu đề'),
    url, createdAt: now, updatedAt: now,
    tags: normalizeTags(input.tags),
    comment: limitedText(input.comment, 10_000, 'Ghi chú bổ sung'),
    reviewed: false,
    delivery: { telegram: { status: 'not_requested', error: '', attempts: 0, sentAt: null } },
  };
}

export function patchNote(note, patch, now = new Date().toISOString()) {
  const updated = { ...note, updatedAt: now };
  if (Object.hasOwn(patch, 'text')) {
    updated.text = limitedText(patch.text, MAX_TEXT_LENGTH, 'Đoạn văn bản');
    if (!updated.text) throw new UserError('Nội dung ghi chú không được để trống.');
    if (updated.text !== note.text) { delete updated.content; delete updated.anchor; }
  }
  if (Object.hasOwn(patch, 'title')) updated.title = limitedText(patch.title, 1000, 'Tiêu đề') || 'Ghi chú';
  if (Object.hasOwn(patch, 'comment')) updated.comment = limitedText(patch.comment, 10_000, 'Ghi chú bổ sung');
  if (Object.hasOwn(patch, 'tags')) updated.tags = normalizeTags(patch.tags);
  if (Object.hasOwn(patch, 'reviewed')) updated.reviewed = Boolean(patch.reviewed);
  return updated;
}

export function normalizeSettings(settings) {
  return {
    defaultDestination: settings?.defaultDestination === 'telegram' ? 'telegram' : 'local',
    telegram: {
      botToken: String(settings?.telegram?.botToken || '').trim(),
      chatId: String(settings?.telegram?.chatId || '').trim(),
    },
  };
}

// All extension mutations go through one service worker and this serial queue.
// This avoids losing notes when several tabs save at the same time.
export function createRepository(storage) {
  let pending = Promise.resolve();
  function serial(operation) {
    const result = pending.then(operation);
    pending = result.catch(() => {});
    return result;
  }
  const array = value => Array.isArray(value) ? value : [];
  const scopeKeys = userId => ({
    notes: userId ? `${NOTES_KEY}:${userId}` : NOTES_KEY,
    settings: userId ? `${SETTINGS_KEY}:${userId}` : SETTINGS_KEY,
    tombstones: `mindnote.deleted:${userId || 'guest'}`,
  });
  async function readState() {
    const initial = await storage.get([ACCOUNT_KEY, NOTES_KEY, SETTINGS_KEY]);
    const session = initial[ACCOUNT_KEY]?.user?.id ? initial[ACCOUNT_KEY] : null;
    const keys = scopeKeys(session?.user.id);
    const values = session ? await storage.get(Object.values(keys)) : initial;
    return { notes: array(values[keys.notes]), tombstones: array(values[keys.tombstones]),
      settings: normalizeSettings(values[keys.settings]), session, keys, guestNotes: array(initial[NOTES_KEY]) };
  }
  function pendingCount(state) {
    return state.notes.filter(note => note.sync?.dirty).length + state.tombstones.length;
  }
  function accountView(state) {
    const session = state.session;
    return {
      configured: true,
      user: session ? { id: session.user.id, email: session.user.email } : null,
      authenticated: Boolean(session?.token), requiresLogin: Boolean(session && !session.token),
      syncStatus: !session ? 'local' : !session.token ? 'auth_required' : session.syncStatus === 'syncing' || session.syncStatus === 'error' ? session.syncStatus : pendingCount(state) || !session.lastSyncedAt ? 'pending' : 'idle',
      error: session?.error || '', lastSyncedAt: session?.lastSyncedAt || null,
      pendingCount: session ? pendingCount(state) : 0, guestNoteCount: state.guestNotes.length,
      conflictCount: session?.conflictCount || 0,
    };
  }
  function checkScope(state, expectedAccountId) {
    if (expectedAccountId !== undefined && (state.session?.user.id || null) !== expectedAccountId) throw new UserError('Tài khoản đã thay đổi. Hãy mở lại ghi chú và thử lại.');
  }
  function appendGuests(notes, tombstones, guests) {
    const known = new Map(notes.map(note => [note.id, note]));
    const deleted = new Set(tombstones.map(item => item.id));
    for (const guest of guests) {
      const note = importedNote(guest);
      const existing = known.get(note.id);
      if (existing && JSON.stringify(publicNote(existing)) === JSON.stringify(publicNote(note))) continue;
      if (existing || deleted.has(note.id)) note.id = crypto.randomUUID();
      const pendingNote = markPending(note);
      notes.push(pendingNote); known.set(note.id, pendingNote);
    }
  }
  async function write(values) {
    try { await storage.set(values); }
    catch { throw new UserError('Không thể lưu dữ liệu vào trình duyệt. Hãy xuất bản sao lưu và kiểm tra dung lượng trống.'); }
  }
  return {
    getState: () => serial(async () => {
      const state = await readState();
      return { notes: state.notes, settings: state.settings, account: accountView(state) };
    }),
    addNote: input => serial(async () => {
      const state = await readState();
      checkScope(state, input.expectedAccountId);
      const { notes, session, keys } = state;
      const created = createNote(input);
      const note = session ? markPending(created) : created;
      await write({ [keys.notes]: [note, ...notes] });
      return note;
    }),
    updateNote: (id, patch, expectedAccountId = undefined) => serial(async () => {
      const state = await readState(); checkScope(state, expectedAccountId);
      const { notes, session, keys } = state;
      const index = notes.findIndex(note => note.id === id);
      if (index < 0) throw new UserError('Ghi chú này không còn trong thư viện.');
      notes[index] = patchNote(notes[index], patch);
      if (session) notes[index] = markPending(notes[index]);
      await write({ [keys.notes]: notes });
      return notes[index];
    }),
    updateDelivery: (id, patch, expectedUserId = undefined) => serial(async () => {
      const state = await readState();
      if (expectedUserId !== undefined && (state.session?.user.id || null) !== expectedUserId) return null;
      const { notes, keys } = state;
      const note = notes.find(note => note.id === id);
      if (!note) return null;
      note.delivery = { ...note.delivery, telegram: { ...note.delivery?.telegram, ...patch } };
      await write({ [keys.notes]: notes });
      return note;
    }),
    deleteNote: (id, expectedAccountId = undefined) => serial(async () => {
      const state = await readState(); checkScope(state, expectedAccountId);
      const { notes, tombstones, session, keys } = state;
      const note = notes.find(item => item.id === id);
      if (session && note) {
        tombstones.push({ id, revision: note.sync?.revision || 0, mutationId: crypto.randomUUID(), dirty: true, deleted: true });
      }
      await write({ [keys.notes]: notes.filter(note => note.id !== id), ...(session ? { [keys.tombstones]: tombstones } : {}) });
    }),
    saveSettings: (input, expectedAccountId = undefined) => serial(async () => {
      const state = await readState(); checkScope(state, expectedAccountId);
      const { keys } = state;
      const settings = normalizeSettings(input);
      await write({ [keys.settings]: settings });
      return settings;
    }),
    importNotes: (inputs, expectedAccountId = undefined) => serial(async () => {
      if (!Array.isArray(inputs) || inputs.length > 1000) throw new UserError('Mỗi lần nhập tối đa 1.000 ghi chú.');
      // Validate the whole file before any write, including records with duplicate IDs.
      const incoming = inputs.map(importedNote);
      if (new TextEncoder().encode(JSON.stringify(incoming)).length > 8 * 1024 * 1024) throw new UserError('Dữ liệu quá lớn. Hãy chia thành tệp nhỏ hơn 8 MB.');
      const state = await readState();
      if (expectedAccountId !== undefined && (state.session?.user.id || null) !== expectedAccountId) throw new UserError('Tài khoản đã thay đổi. Hãy chọn lại tệp và xác nhận nơi nhập ghi chú.');
      const known = new Set(state.notes.map(note => note.id));
      const deleted = new Set(state.tombstones.map(note => note.id));
      let imported = 0, skipped = 0;
      for (let note of incoming) {
        if (known.has(note.id)) { skipped++; continue; }
        if (deleted.has(note.id)) note.id = crypto.randomUUID();
        if (state.session) note = markPending(note);
        known.add(note.id); state.notes.push(note); imported++;
      }
      await write({ [state.keys.notes]: state.notes.sort((a, b) => b.createdAt.localeCompare(a.createdAt)) });
      return { imported, skipped };
    }),
    activateAccount: (credentials, { importGuestNotes = false } = {}) => serial(async () => {
      if (!/^[A-Za-z0-9_-]{1,80}$/.test(credentials?.user?.id || '') || typeof credentials.token !== 'string' || !credentials.token || credentials.token.length > 512) throw new UserError('Phiên đăng nhập không hợp lệ.');
      const keys = scopeKeys(credentials.user.id);
      const stored = await storage.get([NOTES_KEY, keys.notes, keys.tombstones]);
      const notes = array(stored[keys.notes]);
      if (importGuestNotes) {
        appendGuests(notes, array(stored[keys.tombstones]), array(stored[NOTES_KEY]));
      }
      const session = {
        user: { id: credentials.user.id, email: credentials.user.email }, token: credentials.token,
        expiresAt: credentials.expiresAt, syncStatus: 'pending', error: '', lastSyncedAt: null,
      };
      await write({ [ACCOUNT_KEY]: session, [keys.notes]: notes, ...(importGuestNotes ? { [NOTES_KEY]: [] } : {}) });
      return accountView(await readState());
    }),
    clearAccount: () => serial(async () => { await write({ [ACCOUNT_KEY]: null }); }),
    getCredentials: () => serial(async () => (await readState()).session),
    importGuestNotes: (expectedAccountId = undefined) => serial(async () => {
      const state = await readState();
      checkScope(state, expectedAccountId);
      if (!state.session) throw new UserError('Hãy đăng nhập trước khi chuyển ghi chú vào tài khoản.');
      appendGuests(state.notes, state.tombstones, state.guestNotes);
      await write({ [state.keys.notes]: state.notes, [NOTES_KEY]: [] });
      return accountView(await readState());
    }),
    getSyncSnapshot: () => serial(async () => {
      const state = await readState();
      if (!state.session?.token) return null;
      const candidates = [
        ...state.notes.filter(note => note.sync?.dirty).map(note => ({ id: note.id, revision: note.sync.revision, mutationId: note.sync.mutationId, deleted: false, note: publicNote(note) })),
        ...state.tombstones.map(item => ({ id: item.id, revision: item.revision, mutationId: item.mutationId, deleted: true })),
      ];
      const changes = [];
      for (const candidate of candidates.slice(0, 20)) {
        changes.push(candidate);
        if (new TextEncoder().encode(JSON.stringify({ changes })).length > 2.5 * 1024 * 1024 && changes.length > 1) { changes.pop(); break; }
      }
      return { session: state.session, changes };
    }),
    setSyncStatus: (userId, patch, token = undefined) => serial(async () => {
      const state = await readState();
      if (state.session?.user.id !== userId || (token !== undefined && state.session.token !== token)) return;
      await write({ [ACCOUNT_KEY]: { ...state.session, ...patch } });
    }),
    applySync: (snapshot, response) => serial(async () => {
      const state = await readState();
      if (state.session?.user.id !== snapshot.session.user.id || state.session.token !== snapshot.session.token) return null;
      const merged = mergeSync(state, snapshot.changes, response);
      const remaining = pendingCount(merged);
      await write({ [state.keys.notes]: merged.notes, [state.keys.tombstones]: merged.tombstones,
        [ACCOUNT_KEY]: { ...state.session, syncStatus: remaining ? 'pending' : 'idle',
          lastSyncedAt: new Date().toISOString(), conflictCount: merged.conflictCount,
          error: merged.conflictCount ? 'Có thay đổi ở hai thiết bị. Bản trên máy đã được giữ thành ghi chú riêng.' : '' } });
      return remaining;
    }),
  };
}
