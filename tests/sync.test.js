import test from 'node:test';
import assert from 'node:assert/strict';
import { createNote, createRepository, NOTES_KEY, ACCOUNT_KEY } from '../lib/model.js';
import { markPending, publicNote, mergeSync } from '../lib/sync.js';

function memoryStorage(initial = {}) {
  const data = structuredClone(initial);
  return { data, async get(keys) { return structuredClone(Object.fromEntries(keys.map(key => [key, data[key]]))); }, async set(patch) { Object.assign(data, structuredClone(patch)); } };
}
const credentials = id => ({ user: { id, email: `${id}@example.com` }, token: `secret-session-${id}`, expiresAt: '2030-01-01T00:00:00.000Z' });
const record = (note, revision = 1, mutationId = 'remote-update') => ({ id: note.id, revision, mutationId, deleted: false, note: publicNote(note) });

test('guest data stays local and moves into an account only with explicit consent', async () => {
  const repo = createRepository(memoryStorage());
  const guest = await repo.addNote({ text: 'Riêng trên máy' });
  await repo.activateAccount(credentials('alice'));
  assert.equal((await repo.getState()).notes.length, 0);
  assert.equal((await repo.getState()).account.guestNoteCount, 1);
  await repo.importGuestNotes('alice');
  const state = await repo.getState();
  assert.equal(state.notes[0].id, guest.id);
  assert.equal(state.account.guestNoteCount, 0);
  assert.equal(state.notes[0].sync.dirty, true);
  assert.equal(JSON.stringify(state).includes('secret-session'), false);
  await repo.clearAccount();
  assert.equal((await repo.getState()).notes.length, 0);
  await repo.activateAccount(credentials('alice'));
  assert.equal((await repo.getState()).notes[0].text, guest.text);
});

test('account caches, pending changes and Telegram credentials never mix across users', async () => {
  const repo = createRepository(memoryStorage());
  await repo.saveSettings({ defaultDestination: 'telegram', telegram: { botToken: 'guest-token', chatId: '1' } });
  await repo.activateAccount(credentials('alice'));
  assert.equal((await repo.getState()).settings.telegram.botToken, '');
  await repo.addNote({ text: 'Của Alice' });
  await repo.saveSettings({ defaultDestination: 'local', telegram: { botToken: 'alice-token', chatId: '2' } });
  await repo.clearAccount(); await repo.activateAccount(credentials('bob'));
  assert.equal((await repo.getState()).notes.length, 0);
  assert.equal((await repo.getState()).settings.telegram.botToken, '');
  await repo.addNote({ text: 'Của Bob' });
  await repo.clearAccount(); await repo.activateAccount(credentials('alice'));
  assert.equal((await repo.getState()).notes[0].text, 'Của Alice');
  assert.equal((await repo.getState()).settings.telegram.botToken, 'alice-token');
  await repo.clearAccount(); assert.equal((await repo.getState()).settings.telegram.botToken, 'guest-token');
});

test('atomic scope guards reject stale saves, edits, deletes, settings and imports', async () => {
  const repo = createRepository(memoryStorage());
  const guest = await repo.addNote({ text: 'Khách' });
  await repo.activateAccount(credentials('alice'));
  await repo.importNotes([{ ...guest, text: 'Alice' }]);
  await assert.rejects(repo.addNote({ text: 'Sai kho', expectedAccountId: null }), /Tài khoản/);
  await assert.rejects(repo.updateNote(guest.id, { comment: 'Sai' }, null), /Tài khoản/);
  await assert.rejects(repo.deleteNote(guest.id, null), /Tài khoản/);
  await assert.rejects(repo.saveSettings({}, null), /Tài khoản/);
  await assert.rejects(repo.importNotes([{ text: 'Sai' }], null), /Tài khoản/);
  await assert.rejects(repo.importGuestNotes('bob'), /Tài khoản/);
  assert.equal((await repo.getState()).notes[0].text, 'Alice');
});

test('JSON import preserves public fields but discards all identity and delivery metadata', async () => {
  const repo = createRepository(memoryStorage());
  const result = await repo.importNotes([{ id: 'from-backup', text: 'Ghi chú', createdAt: '2025-04-01T12:00:00Z', reviewed: true,
    url: 'javascript:alert(1)', sync: { dirty: false, revision: 999 }, delivery: { telegram: { status: 'pending' } }, token: 'secret', userId: 'other' }]);
  assert.deepEqual(result, { imported: 1, skipped: 0 });
  const note = (await repo.getState()).notes[0];
  assert.equal(note.createdAt, '2025-04-01T12:00:00.000Z'); assert.equal(note.reviewed, true);
  assert.equal(note.url, ''); assert.equal(note.sync, undefined); assert.equal(note.userId, undefined); assert.equal(note.token, undefined);
  assert.equal(note.delivery.telegram.status, 'not_requested');
  assert.deepEqual(await repo.importNotes([note]), { imported: 0, skipped: 1 });
  await assert.rejects(repo.importNotes([{ text: 'Hợp lệ' }, { text: '' }]), /bôi đen/);
  assert.equal((await repo.getState()).notes.length, 1);
});

test('moving guest notes preserves different same-ID content and avoids tombstone collisions', async () => {
  const storage = memoryStorage();
  const repo = createRepository(storage);
  await repo.importNotes([{ id: 'same-id', text: 'Khách khác nội dung' }, { id: 'deleted-id', text: 'Muốn giữ lại' }]);
  await repo.activateAccount(credentials('alice'));
  await repo.importNotes([{ id: 'same-id', text: 'Bản tài khoản' }, { id: 'deleted-id', text: 'Bản đã xóa' }]);
  await repo.deleteNote('deleted-id');
  await repo.importGuestNotes('alice');
  const { notes } = await repo.getState();
  assert.equal(notes.length, 3);
  assert.ok(notes.some(note => note.text === 'Khách khác nội dung'));
  assert.ok(notes.some(note => note.text === 'Muốn giữ lại' && note.id !== 'deleted-id'));
  const snapshot = await repo.getSyncSnapshot();
  assert.equal(new Set(snapshot.changes.map(item => item.id)).size, snapshot.changes.length);
  assert.deepEqual(storage.data[NOTES_KEY], []);
});

test('server acknowledgement preserves edits and deletes made during the request', () => {
  const sent = markPending(createNote({ text: 'Trước khi gửi' }));
  const change = { id: sent.id, mutationId: sent.sync.mutationId, revision: 0, deleted: false, note: publicNote(sent) };
  const edited = markPending({ ...sent, text: 'Vừa sửa khi đang gửi' });
  const response = { records: [record(sent, 1, change.mutationId)], conflicts: [] };
  const merged = mergeSync({ notes: [edited], tombstones: [] }, [change], response);
  assert.equal(merged.notes[0].text, edited.text); assert.equal(merged.notes[0].sync.dirty, true); assert.equal(merged.notes[0].sync.revision, 1);
  const deleted = mergeSync({ notes: [], tombstones: [{ id: sent.id, revision: 0, dirty: true, mutationId: 'later-delete', deleted: true }] }, [change], response);
  assert.equal(deleted.notes.length, 0); assert.equal(deleted.tombstones[0].revision, 1);
});

test('conflicting edits preserve the local version as a separate pending note', () => {
  const local = markPending(createNote({ text: 'Bản sửa trên máy', title: 'Ý tưởng' }));
  local.delivery.telegram.status = 'pending';
  const remote = { ...local, text: 'Bản sửa từ thiết bị khác' };
  const change = { id: local.id, revision: 0, mutationId: local.sync.mutationId, note: publicNote(local), deleted: false };
  const merged = mergeSync({ notes: [local], tombstones: [] }, [change], { records: [record(remote, 2)], conflicts: [local.id] });
  assert.equal(merged.conflictCount, 1); assert.equal(merged.notes.length, 2);
  assert.ok(merged.notes.some(note => note.id === local.id && note.text === remote.text && !note.sync.dirty));
  assert.ok(merged.notes.some(note => note.id !== local.id && note.text === local.text && note.sync.dirty));
  assert.equal(merged.notes.find(note => note.id !== local.id).delivery.telegram.status, 'not_requested', 'A preserved conflict copy must not duplicate a pending Telegram delivery');
});

test('stale deletes keep newer remote edits and acknowledged tombstones stay deleted', () => {
  const remote = createNote({ text: 'Vừa bổ sung từ máy khác' });
  const deletion = { id: remote.id, revision: 1, dirty: true, deleted: true, mutationId: 'delete-mutation' };
  const conflict = mergeSync({ notes: [], tombstones: [deletion] }, [deletion], { records: [record(remote, 2)], conflicts: [remote.id] });
  assert.equal(conflict.notes[0].text, remote.text); assert.equal(conflict.tombstones.length, 0);
  const acknowledged = mergeSync({ notes: [], tombstones: [deletion] }, [deletion], { records: [{ ...record(remote, 3, deletion.mutationId), deleted: true, note: null }], conflicts: [] });
  assert.equal(acknowledged.notes.length, 0); assert.equal(acknowledged.tombstones.length, 0);
});

test('an old response cannot apply after logout or a different account login', async () => {
  const repo = createRepository(memoryStorage());
  await repo.activateAccount(credentials('alice')); const note = await repo.addNote({ text: 'Alice' });
  const snapshot = await repo.getSyncSnapshot();
  await repo.clearAccount(); await repo.activateAccount(credentials('bob'));
  assert.equal(await repo.applySync(snapshot, { records: [record(note)], conflicts: [] }), null);
  assert.equal((await repo.getState()).notes.length, 0);
  await repo.setSyncStatus('alice', { token: '', syncStatus: 'error' }, snapshot.session.token);
  assert.equal((await repo.getCredentials()).user.id, 'bob');
});

test('sync batches respect UTF-8 request size as well as the 20-record limit', async () => {
  const repo = createRepository(memoryStorage());
  await repo.activateAccount(credentials('alice'));
  await Promise.all(Array.from({ length: 20 }, () => repo.addNote({ text: 'ế'.repeat(100000) })));
  const snapshot = await repo.getSyncSnapshot();
  assert.ok(snapshot.changes.length < 20 && snapshot.changes.length > 0);
  assert.ok(new TextEncoder().encode(JSON.stringify({ changes: snapshot.changes })).length <= 2.5 * 1024 * 1024);
});

test('invalid sync data never replaces the repository cache', async () => {
  const storage = memoryStorage(); const repo = createRepository(storage);
  await repo.activateAccount(credentials('alice')); const note = await repo.addNote({ text: 'Phải giữ' });
  const snapshot = await repo.getSyncSnapshot(); const before = structuredClone(storage.data);
  await assert.rejects(repo.applySync(snapshot, { records: [record(note), { id: 'bad' }], conflicts: [] }), /không hợp lệ/);
  assert.deepEqual(storage.data, before);
  assert.ok(!JSON.stringify((await repo.getState()).account).includes(storage.data[ACCOUNT_KEY].token));
});
