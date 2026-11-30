import { UserError, safeUrl } from './model.js';
import { publicNote } from './sync.js';

const SITES_KEY = 'mindnote.enabledSites';
const SCRIPT_PREFIX = 'mindnote-site-';
const SIDEBAR_KEY = 'mindnote.sidebarTabs';

export function canonicalPageUrl(value) {
  const safe = safeUrl(value);
  if (!safe) return '';
  const url = new URL(safe);
  if (url.hostname.includes('*')) return '';
  // Hash routes identify distinct app documents; ordinary section links do not.
  if (!/^#!?\//.test(url.hash)) url.hash = '';
  else url.hash = url.hash.split(':~:')[0];
  return url.href;
}
export function pageOrigin(value) {
  const safe = safeUrl(value);
  if (!safe) return '';
  const url = new URL(safe);
  if (url.hostname.includes('*')) return '';
  if ((url.hostname === 'chrome.google.com' && url.pathname.startsWith('/webstore')) || url.hostname === 'chromewebstore.google.com' || url.hostname === 'microsoftedge.microsoft.com' && url.pathname.startsWith('/addons')) return '';
  return `${url.protocol}//${url.hostname}/*`;
}
export function sourceFragmentUrl(note) {
  const url = new URL(safeUrl(note.url));
  const quote = (note.anchor?.exact || note.text || '').toWellFormed().replace(/\s+/g, ' ').trim();
  if (!quote) return url.href;
  const characters = Array.from(quote);
  const fragment = characters.length > 300 ? encodeURIComponent(characters.slice(0, 150).join('')) + ',' + encodeURIComponent(characters.slice(-150).join('')) : encodeURIComponent(quote);
  const originalHash = url.hash.split(':~:')[0];
  url.hash = originalHash + ':~:text=' + fragment;
  return url.href;
}

export function createPageTools({ api, repository, saveNote, updateNote }) {
  let siteTask = Promise.resolve();
  let uiTask = Promise.resolve();
  let notifyTimer;
  function serialSite(operation) { const result = siteTask.then(operation); siteTask = result.catch(() => {}); return result; }
  function serialUi(operation) { const result = uiTask.then(operation); uiTask = result.catch(() => {}); return result; }
  // Session storage keeps UI state across refresh, without carrying tab IDs
  // into the next browser session or mixing them with the note database.
  const uiStorage = api.storage.session || api.storage.local;
  async function sidebarTabs() {
    const stored = await uiStorage.get([SIDEBAR_KEY]);
    const value = stored[SIDEBAR_KEY];
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  }
  async function sidebarOpen(tabId, origin) {
    await uiTask;
    const saved = (await sidebarTabs())[String(tabId)];
    return saved?.origin === origin && saved.open === true;
  }
  function rememberSidebar(tabId, origin, open) {
    return serialUi(async () => {
      const states = await sidebarTabs();
      states[String(tabId)] = { origin, open, updatedAt: Date.now() };
      const bounded = Object.fromEntries(Object.entries(states).sort((a, b) => (b[1]?.updatedAt || 0) - (a[1]?.updatedAt || 0)).slice(0, 500));
      await uiStorage.set({ [SIDEBAR_KEY]: bounded });
    });
  }
  function forgetTab(tabId) {
    return serialUi(async () => {
      const states = await sidebarTabs();
      if (!Object.hasOwn(states, String(tabId))) return;
      delete states[String(tabId)]; await uiStorage.set({ [SIDEBAR_KEY]: states });
    });
  }
  async function enabledSites() {
    const stored = await api.storage.local.get([SITES_KEY]);
    return Array.isArray(stored[SITES_KEY]) ? [...new Set(stored[SITES_KEY].filter(origin => typeof origin === 'string' && /^https?:\/\/[^/]+\/\*$/.test(origin) && pageOrigin(origin.slice(0, -1)) === origin))].slice(0, 500) : [];
  }
  async function activeTab(tabId) {
    if (Number.isInteger(tabId)) return api.tabs.get(tabId);
    return (await api.tabs.query({ active: true, currentWindow: true }))[0];
  }
  async function mount(tabId, openSidebar = false) {
    await api.scripting.executeScript({ target: { tabId },
      func: async (root, open) => { const module = await import(root + 'content/main.js'); await module.mountPageTools({ openSidebar: open }); return true; },
      args: [api.runtime.getURL(''), openSidebar] });
  }
  async function registrationId(origin) {
    const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(origin));
    return SCRIPT_PREFIX + [...new Uint8Array(hash)].slice(0, 12).map(byte => byte.toString(16).padStart(2, '0')).join('');
  }
  async function reconcileInternal() {
    const sites = await enabledSites();
    const desired = [];
    for (const origin of sites) if (await api.permissions.contains({ origins: [origin] })) desired.push({ id: await registrationId(origin), origin });
    const existing = (await api.scripting.getRegisteredContentScripts()).filter(script => script.id.startsWith(SCRIPT_PREFIX));
    const wanted = new Set(desired.map(item => item.id));
    const obsolete = existing.filter(script => !wanted.has(script.id)).map(script => script.id);
    if (obsolete.length) await api.scripting.unregisterContentScripts({ ids: obsolete });
    const registered = new Set(existing.map(script => script.id));
    const additions = desired.filter(item => !registered.has(item.id)).map(item => ({ id: item.id, matches: [item.origin], js: ['content/loader.js'], runAt: 'document_idle', allFrames: false, persistAcrossSessions: true }));
    if (additions.length) await api.scripting.registerContentScripts(additions);
  }
  function reconcile() { return serialSite(reconcileInternal); }
  async function disableRevokedSites() {
    const revoked = [];
    for (const origin of await enabledSites()) if (!await api.permissions.contains({ origins: [origin] })) revoked.push(origin);
    if (!revoked.length) return;
    const tabs = await api.tabs.query({});
    await Promise.allSettled(tabs.filter(tab => tab.id).map(tab => api.tabs.sendMessage(tab.id, { type: 'MINDNOTE_DISABLE_SITE', origins: revoked })));
  }
  async function getAccess(tabId) {
    const tab = await activeTab(tabId);
    const origin = pageOrigin(tab?.url);
    const allowed = origin && await api.permissions.contains({ origins: [origin] });
    return { supported: Boolean(origin), enabled: Boolean(allowed && (await enabledSites()).includes(origin)),
      origin, hostname: origin ? new URL(tab.url).hostname : '', tabId: tab?.id };
  }
  async function setEnabled(tabId, enabled, { mountNow = true } = {}) {
    return serialSite(async () => {
      const tab = await activeTab(tabId), origin = pageOrigin(tab?.url);
      if (!origin) throw new UserError('Trang này không cho phép nút lưu và sidebar. Bạn vẫn có thể dán vào Ghi chú nhanh.');
      if (enabled && !await api.permissions.contains({ origins: [origin] })) throw new UserError('Hãy cho phép MindNote hoạt động trên website này trước.');
      const sites = await enabledSites();
      const next = enabled ? [...new Set([...sites, origin])] : sites.filter(item => item !== origin);
      if (next.length > 500) throw new UserError('Đã bật trên nhiều website. Hãy tắt một website trước khi thêm.');
      await api.storage.local.set({ [SITES_KEY]: next });
      await reconcileInternal();
      if (enabled && mountNow) await mount(tab.id, false);
      if (!enabled) {
        await serialUi(async () => {
          const states = await sidebarTabs();
          for (const [id, state] of Object.entries(states)) if (state?.origin === origin) delete states[id];
          await uiStorage.set({ [SIDEBAR_KEY]: states });
        });
        const tabs = await api.tabs.query({});
        await Promise.allSettled(tabs.filter(item => item.id && pageOrigin(item.url) === origin).map(item => api.tabs.sendMessage(item.id, { type: 'MINDNOTE_DISABLE' })));
      }
      return getAccess(tab.id);
    });
  }
  async function openSidebar() {
    const tab = await activeTab();
    const origin = pageOrigin(tab?.url);
    if (!tab?.id || !origin) throw new UserError('Trang này không cho phép mở sidebar. Hãy mở thư viện hoặc dùng Ghi chú nhanh.');
    const allowed = await api.permissions.contains({ origins: [origin] });
    await rememberSidebar(tab.id, origin, true);
    try {
      // The popup requests durable access in its user gesture. If access is
      // granted, opening the sidebar also registers its refresh bootstrap.
      if (allowed && !(await enabledSites()).includes(origin)) await setEnabled(tab.id, true, { mountNow: false });
      await mount(tab.id, true);
    }
    catch { throw new UserError('Chưa mở được sidebar. Hãy tải lại trang, hoặc bật MindNote trên website này.'); }
    return { persistent: Boolean(allowed) };
  }
  async function restoreForTab(tabId) {
    const tab = await api.tabs.get(tabId);
    const origin = pageOrigin(tab?.url);
    if (!origin || !(await enabledSites()).includes(origin) || !await api.permissions.contains({ origins: [origin] })) return false;
    await reconcile();
    await mount(tabId, false);
    return true;
  }
  function checkScope(state, expected) {
    if (expected !== undefined && (state.account.user?.id || null) !== expected) throw new UserError('Tài khoản đã thay đổi. Hãy mở lại ghi chú và thử lại.');
  }
  function matchingNote(state, id, url) {
    const note = state.notes.find(item => item.id === id);
    if (!note || !canonicalPageUrl(url) || canonicalPageUrl(note.url) !== canonicalPageUrl(url)) throw new UserError('Ghi chú này không thuộc trang đang mở hoặc không còn trong kho hiện tại.');
    return note;
  }
  async function handleContentMessage(message, sender) {
    const url = safeUrl(sender.url);
    if (!url || !sender.tab?.id || sender.frameId && sender.frameId !== 0) throw new UserError('Trang này chưa hỗ trợ sidebar MindNote.');
    const state = await repository.getState();
    checkScope(state, message.expectedAccountId);
    switch (message.type) {
      case 'PAGE_GET_STATE': {
        const origin = pageOrigin(url);
        return { ok: true,
          notes: state.notes.filter(note => canonicalPageUrl(note.url) === canonicalPageUrl(url)).map(publicNote),
          account: state.account,
          pageTools: { sidebarOpen: await sidebarOpen(sender.tab.id, origin), persistent: (await enabledSites()).includes(origin) && await api.permissions.contains({ origins: [origin] }) } };
      }
      case 'PAGE_SET_SIDEBAR_STATE': {
        const origin = pageOrigin(url);
        if (!origin || typeof message.open !== 'boolean') throw new UserError('Trạng thái sidebar chưa hợp lệ.');
        await rememberSidebar(sender.tab.id, origin, message.open);
        return { ok: true };
      }
      case 'PAGE_SAVE_SELECTION': {
        const input = message.note;
        if (!input || canonicalPageUrl(input.url) !== canonicalPageUrl(url)) throw new UserError('Đoạn được chọn không thuộc trang đang mở. Hãy chọn lại.');
        const note = await saveNote({ text: input.text, title: input.title, url, content: input.content, anchor: input.anchor,
          expectedAccountId: message.expectedAccountId === undefined ? state.account.user?.id || null : message.expectedAccountId });
        return { ok: true, note: publicNote(note) };
      }
      case 'PAGE_UPDATE_NOTE': {
        matchingNote(state, message.id, url);
        if (typeof message.patch?.reviewed !== 'boolean') throw new UserError('Thao tác ghi chú chưa hợp lệ.');
        const note = await updateNote(message.id, { reviewed: message.patch.reviewed }, message.expectedAccountId === undefined ? state.account.user?.id || null : message.expectedAccountId);
        return { ok: true, note: publicNote(note) };
      }
      case 'PAGE_OPEN_LIBRARY': {
        if (message.id) matchingNote(state, message.id, url);
        await api.tabs.create({ url: api.runtime.getURL('library.html') + (message.id ? '#' + encodeURIComponent(message.id) : '') });
        return { ok: true };
      }
      default: throw new UserError('Trang web không được phép thực hiện thao tác này.');
    }
  }
  async function waitForLoad(tabId) {
    const current = await api.tabs.get(tabId);
    if (current.status === 'complete') return current;
    return new Promise(resolve => {
      const done = async () => { clearTimeout(timer); api.tabs.onUpdated.removeListener(listener); api.tabs.onRemoved.removeListener(removed); try { resolve(await api.tabs.get(tabId)); } catch { resolve(null); } };
      const listener = (id, change) => { if (id === tabId && change.status === 'complete') void done(); };
      const removed = id => { if (id === tabId) void done(); };
      const timer = setTimeout(() => { void done(); }, 15000);
      api.tabs.onUpdated.addListener(listener); api.tabs.onRemoved.addListener(removed);
    });
  }
  async function openSource(id, expectedAccountId) {
    const state = await repository.getState(); checkScope(state, expectedAccountId);
    const note = state.notes.find(item => item.id === id);
    if (!note || !safeUrl(note.url)) throw new UserError('Ghi chú này không có đường dẫn nguồn hợp lệ.');
    const origin = pageOrigin(note.url);
    const allowed = origin && await api.permissions.contains({ origins: [origin] });
    if (!note.anchor || !allowed) {
      await api.tabs.create({ url: note.anchor ? sourceFragmentUrl(note) : safeUrl(note.url) });
      return { mode: note.anchor ? 'text_fragment' : 'source' };
    }
    const tab = await api.tabs.create({ url: safeUrl(note.url) });
    try {
      const loaded = await waitForLoad(tab.id);
      if (!loaded || canonicalPageUrl(loaded.url) !== canonicalPageUrl(note.url)) return { mode: 'source', status: 'not_found' };
      const latest = await repository.getState(); checkScope(latest, expectedAccountId === undefined ? state.account.user?.id || null : expectedAccountId);
      matchingNote(latest, note.id, loaded.url);
      await rememberSidebar(tab.id, origin, true);
      if (!(await enabledSites()).includes(origin)) await setEnabled(tab.id, true, { mountNow: false });
      await mount(tab.id, true);
      const finalState = await repository.getState();
      const expected = expectedAccountId === undefined ? state.account.user?.id || null : expectedAccountId;
      checkScope(finalState, expected);
      const currentNote = matchingNote(finalState, note.id, loaded.url);
      const result = await api.tabs.sendMessage(tab.id, { type: 'MINDNOTE_LOCATE', note: publicNote(currentNote), expectedAccountId: expected });
      return { mode: result?.status === 'found' ? 'located' : 'source', status: result?.status || 'not_found' };
    } catch (error) {
      if (error instanceof UserError) throw error;
      return { mode: 'source', status: 'not_found' };
    }
  }
  function notifyAll() {
    clearTimeout(notifyTimer);
    notifyTimer = setTimeout(() => {
      void api.tabs.query({}).then(tabs => Promise.allSettled(tabs.filter(tab => tab.id).map(tab => api.tabs.sendMessage(tab.id, { type: 'MINDNOTE_NOTES_CHANGED' })))).catch(() => {});
    }, 100);
  }
  return { getAccess, setEnabled, openSidebar, openSource, handleContentMessage, reconcile, disableRevokedSites, notifyAll, restoreForTab, forgetTab };
}
