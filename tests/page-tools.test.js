import test from 'node:test';
import assert from 'node:assert/strict';
import { canonicalPageUrl, pageOrigin, sourceFragmentUrl, createPageTools } from '../lib/page-tools.js';
import { createRepository, NOTES_KEY, SETTINGS_KEY } from '../lib/model.js';

function event() {
  const listeners = new Set();
  return { listeners, addListener(listener) { listeners.add(listener); }, removeListener(listener) { listeners.delete(listener); } };
}

async function harness({ url = 'https://example.com/article', allowed = [], stored = {}, locateStatus = 'found', withSession = false } = {}) {
  const values = structuredClone(stored);
  const sessionValues = {};
  const permissions = new Set(allowed);
  const tabs = new Map([[3, { id: 3, url, title: 'Bài đọc', status: 'complete', active: true }]]);
  const registrations = [];
  const created = [], messages = [], injections = [], saved = [], updates = [];
  let nextTab = 10;
  const storage = {
    async setAccessLevel() {},
    async get(keys) { return structuredClone(Object.fromEntries(keys.filter(key => key in values).map(key => [key, values[key]]))); },
    async set(patch) { Object.assign(values, structuredClone(patch)); },
  };
  const repository = createRepository(storage);
  const api = {
    runtime: { id: 'mindnote-page-test', getURL(file) { return `chrome-extension://mindnote-page-test/${file}`; } },
    storage: { local: storage, ...(withSession ? { session: {
      async get(keys) { return structuredClone(Object.fromEntries(keys.filter(key => key in sessionValues).map(key => [key, sessionValues[key]]))); },
      async set(patch) { Object.assign(sessionValues, structuredClone(patch)); },
    } } : {}) },
    permissions: { async contains({ origins }) { return origins.every(origin => permissions.has(origin)); } },
    tabs: {
      async get(id) { if (!tabs.has(id)) throw new Error('Missing tab'); return structuredClone(tabs.get(id)); },
      async query(query) { return [...tabs.values()].filter(tab => !query.active || tab.active).map(tab => structuredClone(tab)); },
      async create(details) { const tab = { ...details, id: ++nextTab, status: 'complete' }; created.push(tab); tabs.set(tab.id, tab); return structuredClone(tab); },
      async sendMessage(tabId, message) { messages.push({ tabId, message }); return { ok: true, status: locateStatus }; },
      onUpdated: event(), onRemoved: event(),
    },
    scripting: {
      async executeScript(details) { injections.push(details); return [{ result: true }]; },
      async getRegisteredContentScripts() { return structuredClone(registrations); },
      async registerContentScripts(items) { registrations.push(...structuredClone(items)); },
      async unregisterContentScripts({ ids }) { for (let index = registrations.length - 1; index >= 0; index--) if (ids.includes(registrations[index].id)) registrations.splice(index, 1); },
    },
  };
  const tools = createPageTools({ api, repository,
    async saveNote(input) { saved.push(input); return repository.addNote(input); },
    async updateNote(id, patch, expectedAccountId) { updates.push({ id, patch, expectedAccountId }); return repository.updateNote(id, patch, expectedAccountId); },
  });
  return { api, tools, repository, values, sessionValues, permissions, tabs, registrations, created, messages, injections, saved, updates,
    sender: { id: api.runtime.id, url, frameId: 0, tab: { id: 3, url } } };
}

function recreatedTools(h) {
  return createPageTools({ api: h.api, repository: h.repository,
    saveNote: input => h.repository.addNote(input),
    updateNote: (id, patch, expectedAccountId) => h.repository.updateNote(id, patch, expectedAccountId),
  });
}

test('page origins are exact HTTP(S) sites and protected or wildcard URLs are unsupported', () => {
  assert.equal(pageOrigin('https://example.com:8443/article'), 'https://example.com/*');
  assert.equal(pageOrigin('http://127.0.0.1:8787/article'), 'http://127.0.0.1/*');
  for (const url of ['chrome://extensions', 'file:///private.txt', 'javascript:alert(1)', 'https://chromewebstore.google.com/detail/test',
    'https://chrome.google.com/webstore/detail/test', 'https://microsoftedge.microsoft.com/addons/detail/test', 'https://*/page', 'https://*.example.com/page']) {
    assert.equal(pageOrigin(url), '', url);
  }
});

test('canonical URLs retain query and app routes while removing regular section and text fragments', () => {
  assert.equal(canonicalPageUrl('https://user:password@example.com/article?q=1#part'), 'https://example.com/article?q=1');
  assert.equal(canonicalPageUrl('https://example.com/app#/conversation/42:~:text=hello'), 'https://example.com/app#/conversation/42');
  assert.notEqual(canonicalPageUrl('https://example.com/app#/conversation/42'), canonicalPageUrl('https://example.com/app#/conversation/43'));
  assert.equal(canonicalPageUrl('data:text/plain,private'), '');
});

test('source fragments encode selected text and preserve ordinary source sections', () => {
  const url = sourceFragmentUrl({ url: 'https://example.com/article?q=1#section', anchor: { exact: 'Chào bạn & giữ lại, "điều hay"' } });
  assert.ok(url.startsWith('https://example.com/article?q=1#section:~:text='));
  assert.ok(url.includes('%26') && url.includes('%2C') && url.includes('%22'));
  assert.equal(decodeURIComponent(url.split(':~:text=')[1]), 'Chào bạn & giữ lại, "điều hay"');
});

test('long source fragments do not split emoji surrogate pairs', () => {
  const text = 'a'.repeat(149) + '🌱' + 'b'.repeat(200) + '🌱' + 'c'.repeat(149);
  const url = sourceFragmentUrl({ url: 'https://example.com/article', anchor: { exact: text } });
  const fragments = url.split(':~:text=')[1].split(',').map(decodeURIComponent);
  assert.equal(fragments.length, 2);
  assert.ok(text.startsWith(fragments[0])); assert.ok(text.endsWith(fragments[1]));
  assert.ok(!fragments.some(value => /[\uD800-\uDBFF]$|^[\uDC00-\uDFFF]/.test(value)));
});

test('page state exposes only current-page public notes, with no delivery, settings or session token', async () => {
  const h = await harness();
  await h.repository.activateAccount({ user: { id: 'alice', email: 'alice@example.com' }, token: 'PRIVATE_SESSION_TOKEN', expiresAt: '2030-01-01T00:00:00.000Z' });
  await h.repository.saveSettings({ defaultDestination: 'telegram', telegram: { botToken: 'PRIVATE_BOT_TOKEN', chatId: '123' } });
  const local = await h.repository.addNote({ text: 'Trên trang này', url: 'https://example.com/article#section' });
  await h.repository.addNote({ text: 'Nội dung từ trang khác phải được giữ kín', url: 'https://example.com/private-conversation' });
  await h.repository.updateDelivery(local.id, { status: 'failed', error: 'PRIVATE_TRANSPORT_DETAILS' });
  const result = await h.tools.handleContentMessage({ type: 'PAGE_GET_STATE' }, h.sender);
  assert.equal(result.ok, true); assert.equal(result.notes.length, 1); assert.equal(result.notes[0].text, local.text);
  assert.equal(result.notes[0].sync, undefined); assert.equal(result.notes[0].delivery, undefined); assert.equal(result.settings, undefined);
  const output = JSON.stringify(result);
  for (const secret of ['PRIVATE_SESSION_TOKEN', 'PRIVATE_BOT_TOKEN', 'PRIVATE_TRANSPORT_DETAILS', 'Nội dung từ trang khác']) assert.equal(output.includes(secret), false);
});

test('content scripts cannot invoke trusted account, full-library or arbitrary mutation messages', async () => {
  const h = await harness();
  for (const type of ['GET_STATE', 'SAVE_SETTINGS', 'ACCOUNT_LOGIN', 'ACCOUNT_LOGOUT', 'IMPORT_NOTES', 'DELETE_NOTE', 'UPDATE_NOTE', 'SET_PAGE_TOOLS', 'GET_TELEGRAM_CHATS']) {
    await assert.rejects(h.tools.handleContentMessage({ type, settings: { telegram: {} } }, h.sender), /không được phép/, type);
  }
  assert.equal(h.saved.length, 0); assert.equal(h.updates.length, 0); assert.equal(h.created.length, 0);
  await assert.rejects(h.tools.handleContentMessage({ type: 'PAGE_GET_STATE' }, { ...h.sender, frameId: 2 }), /chưa hỗ trợ/);
  await assert.rejects(h.tools.handleContentMessage({ type: 'PAGE_GET_STATE' }, { ...h.sender, url: 'javascript:alert(1)' }), /chưa hỗ trợ/);
});

test('page saves are bound to sender URL and discard settings or identity fields from payloads', async () => {
  const h = await harness();
  await assert.rejects(h.tools.handleContentMessage({ type: 'PAGE_SAVE_SELECTION', note: { text: 'Sai nguồn', url: 'https://other.example/article' } }, h.sender), /không thuộc trang/);
  assert.equal(h.saved.length, 0);
  const result = await h.tools.handleContentMessage({ type: 'PAGE_SAVE_SELECTION', expectedAccountId: null,
    note: { text: 'Chỉ lưu đoạn này', title: 'Bài đọc', url: 'https://example.com/article#selected', token: 'UNTRUSTED_TOKEN', settings: { telegram: { botToken: 'UNTRUSTED_TOKEN' } }, userId: 'bob' } }, h.sender);
  assert.equal(result.ok, true); assert.equal(result.note.url, h.sender.url);
  assert.deepEqual(Object.keys(h.saved[0]).sort(), ['anchor', 'content', 'expectedAccountId', 'text', 'title', 'url'].sort());
  assert.equal(JSON.stringify(await h.repository.getState()).includes('UNTRUSTED_TOKEN'), false);
});

test('page review updates require same page and scope, and cannot edit other note fields', async () => {
  const h = await harness();
  const note = await h.repository.addNote({ text: 'Giữ nguyên', url: h.sender.url });
  const other = await h.repository.addNote({ text: 'Trang khác', url: 'https://example.com/elsewhere' });
  await assert.rejects(h.tools.handleContentMessage({ type: 'PAGE_UPDATE_NOTE', id: other.id, patch: { reviewed: true } }, h.sender), /không thuộc trang/);
  await assert.rejects(h.tools.handleContentMessage({ type: 'PAGE_UPDATE_NOTE', id: note.id, patch: { reviewed: true }, expectedAccountId: 'another-user' }, h.sender), /Tài khoản/);
  const result = await h.tools.handleContentMessage({ type: 'PAGE_UPDATE_NOTE', id: note.id, patch: { reviewed: true, text: 'Malicious replacement', comment: 'Malicious comment' }, expectedAccountId: null }, h.sender);
  assert.equal(result.note.reviewed, true); assert.equal(result.note.text, note.text); assert.equal(result.note.comment, '');
  assert.deepEqual(h.updates[0].patch, { reviewed: true });
});

test('enabling a site requires permission and registers only the explicit origin', async () => {
  const h = await harness();
  await assert.rejects(h.tools.setEnabled(3, true), /cho phép/);
  assert.equal(h.registrations.length, 0); assert.equal(h.injections.length, 0);
  h.permissions.add('https://example.com/*');
  const enabled = await h.tools.setEnabled(3, true);
  assert.equal(enabled.enabled, true); assert.equal(h.registrations.length, 1);
  assert.deepEqual(h.registrations[0].matches, ['https://example.com/*']);
  assert.deepEqual(h.registrations[0].js, ['content/loader.js']); assert.equal(h.registrations[0].allFrames, false);
  assert.equal(h.injections.length, 1);
  await h.tools.setEnabled(3, true); assert.equal(h.registrations.length, 1, 'Repeated enable does not register duplicate scripts');
  await h.tools.setEnabled(3, false);
  assert.equal(h.registrations.length, 0); assert.equal((await h.tools.getAccess(3)).enabled, false);
  assert.ok(h.messages.some(item => item.message.type === 'MINDNOTE_DISABLE'));
  assert.equal(h.permissions.has('https://example.com/*'), true, 'Disabling UI does not revoke permissions used by explicit source opening');
});

test('opening a sidebar with granted site access registers reload persistence and saves its open state', async () => {
  const h = await harness({ allowed: ['https://example.com/*'] });
  const opened = await h.tools.openSidebar();
  assert.deepEqual(opened, { persistent: true });
  assert.deepEqual(h.values['mindnote.enabledSites'], ['https://example.com/*']);
  assert.equal(h.registrations.length, 1);
  assert.deepEqual(h.registrations[0].matches, ['https://example.com/*']);
  assert.equal(h.registrations[0].persistAcrossSessions, true);
  assert.equal(h.injections.at(-1).args[1], true, 'The current document opens the panel immediately');
  const state = await h.tools.handleContentMessage({ type: 'PAGE_GET_STATE' }, h.sender);
  assert.deepEqual(state.pageTools, { sidebarOpen: true, persistent: true });
});

test('a user-closed sidebar remains closed after the service worker is recreated', async () => {
  const h = await harness({ allowed: ['https://example.com/*'] });
  await h.tools.openSidebar();
  assert.deepEqual(await h.tools.handleContentMessage({ type: 'PAGE_SET_SIDEBAR_STATE', open: false }, h.sender), { ok: true });
  const restarted = recreatedTools(h);
  const state = await restarted.handleContentMessage({ type: 'PAGE_GET_STATE' }, h.sender);
  assert.deepEqual(state.pageTools, { sidebarOpen: false, persistent: true });
  await restarted.restoreForTab(3);
  assert.equal(h.injections.at(-1).args[1], false, 'Reload bootstrap must leave open/closed restoration to the saved state');
  assert.equal((await restarted.handleContentMessage({ type: 'PAGE_GET_STATE' }, h.sender)).pageTools.sidebarOpen, false);
});

test('sidebar UI state is isolated by tab and origin and validates boolean state writes', async () => {
  const h = await harness();
  const secondTab = { ...h.sender, tab: { id: 4, url: h.sender.url } };
  const otherOrigin = { ...h.sender, url: 'https://other.example/reading', tab: { id: 3, url: 'https://other.example/reading' } };
  await h.tools.handleContentMessage({ type: 'PAGE_SET_SIDEBAR_STATE', open: true }, h.sender);
  assert.equal((await h.tools.handleContentMessage({ type: 'PAGE_GET_STATE' }, h.sender)).pageTools.sidebarOpen, true);
  assert.equal((await h.tools.handleContentMessage({ type: 'PAGE_GET_STATE' }, secondTab)).pageTools.sidebarOpen, false);
  assert.equal((await h.tools.handleContentMessage({ type: 'PAGE_GET_STATE' }, otherOrigin)).pageTools.sidebarOpen, false);
  await h.tools.handleContentMessage({ type: 'PAGE_SET_SIDEBAR_STATE', open: true }, secondTab);
  await h.tools.handleContentMessage({ type: 'PAGE_SET_SIDEBAR_STATE', open: false }, h.sender);
  assert.equal((await h.tools.handleContentMessage({ type: 'PAGE_GET_STATE' }, secondTab)).pageTools.sidebarOpen, true);
  const before = structuredClone(h.values);
  for (const open of ['true', 1, null, undefined]) {
    await assert.rejects(h.tools.handleContentMessage({ type: 'PAGE_SET_SIDEBAR_STATE', open }, h.sender), /chưa hợp lệ/);
  }
  assert.deepEqual(h.values, before);
});

test('disabling a site clears its saved panels while closing a tab cleans only that tab', async () => {
  const h = await harness({ allowed: ['https://example.com/*'] });
  await h.tools.openSidebar();
  const secondTab = { ...h.sender, tab: { id: 4, url: h.sender.url } };
  const otherTab = { ...h.sender, url: 'https://other.example/reading', tab: { id: 5, url: 'https://other.example/reading' } };
  await h.tools.handleContentMessage({ type: 'PAGE_SET_SIDEBAR_STATE', open: true }, secondTab);
  await h.tools.handleContentMessage({ type: 'PAGE_SET_SIDEBAR_STATE', open: true }, otherTab);
  await h.tools.setEnabled(3, false);
  assert.equal((await h.tools.handleContentMessage({ type: 'PAGE_GET_STATE' }, h.sender)).pageTools.sidebarOpen, false);
  assert.equal((await h.tools.handleContentMessage({ type: 'PAGE_GET_STATE' }, secondTab)).pageTools.sidebarOpen, false);
  assert.equal((await h.tools.handleContentMessage({ type: 'PAGE_GET_STATE' }, otherTab)).pageTools.sidebarOpen, true);
  assert.equal(Object.hasOwn(h.values['mindnote.sidebarTabs'], '3'), false);
  assert.equal(Object.hasOwn(h.values['mindnote.sidebarTabs'], '4'), false);
  await h.tools.forgetTab(5);
  assert.deepEqual(h.values['mindnote.sidebarTabs'], {});
  await h.tools.forgetTab(999);
  assert.deepEqual(h.values['mindnote.sidebarTabs'], {});
});

test('reload recovery injects only sites that are both enabled and currently granted', async () => {
  const h = await harness({ stored: { 'mindnote.enabledSites': ['https://example.com/*'] } });
  assert.equal(await h.tools.restoreForTab(3), false);
  assert.equal(h.injections.length, 0);
  h.permissions.add('https://example.com/*');
  assert.equal(await h.tools.restoreForTab(3), true);
  assert.equal(h.injections.length, 1);
  assert.deepEqual(h.registrations[0].matches, ['https://example.com/*']);
  h.tabs.set(4, { id: 4, url: 'https://other.example/reading', status: 'complete' });
  h.permissions.add('https://other.example/*');
  assert.equal(await h.tools.restoreForTab(4), false, 'Permission alone never enables another site');
  assert.equal(h.injections.length, 1);
  h.permissions.delete('https://example.com/*');
  assert.equal(await h.tools.restoreForTab(3), false);
  assert.equal(h.injections.length, 1);
});

test('opening without durable host permission stays temporary and never auto-registers', async () => {
  const h = await harness();
  assert.deepEqual(await h.tools.openSidebar(), { persistent: false });
  assert.equal(h.registrations.length, 0);
  assert.equal(h.values['mindnote.enabledSites'], undefined);
  assert.equal(h.injections.length, 1);
  assert.equal(h.injections[0].args[1], true);
  const state = await h.tools.handleContentMessage({ type: 'PAGE_GET_STATE' }, h.sender);
  assert.deepEqual(state.pageTools, { sidebarOpen: true, persistent: false });
  assert.equal(await recreatedTools(h).restoreForTab(3), false);
  assert.equal(h.injections.length, 1);
});

test('real session storage keeps panel state out of the persistent note database', async () => {
  const h = await harness({ allowed: ['https://example.com/*'], withSession: true });
  await h.tools.openSidebar();
  assert.equal(h.values['mindnote.sidebarTabs'], undefined);
  assert.equal(h.sessionValues['mindnote.sidebarTabs']['3'].open, true);
  assert.equal((await recreatedTools(h).handleContentMessage({ type: 'PAGE_GET_STATE' }, h.sender)).pageTools.sidebarOpen, true);
  await recreatedTools(h).handleContentMessage({ type: 'PAGE_SET_SIDEBAR_STATE', open: false }, h.sender);
  assert.equal((await h.tools.handleContentMessage({ type: 'PAGE_GET_STATE' }, h.sender)).pageTools.sidebarOpen, false);
});

test('reconciliation never registers broad wildcard origins from malformed saved preferences', async () => {
  const h = await harness({ allowed: ['https://*/*', 'https://*.example.com/*', 'https://example.com/*'],
    stored: { 'mindnote.enabledSites': ['https://*/*', 'https://*.example.com/*', 'https://example.com/*'] } });
  await h.tools.reconcile();
  assert.deepEqual(h.registrations.flatMap(item => item.matches), ['https://example.com/*']);
});

test('revoked site access unregisters scripts and disables only the revoked origins on loaded pages', async () => {
  const h = await harness({ allowed: ['https://example.com/*', 'https://other.example/*', 'https://api.telegram.org/*'],
    stored: { 'mindnote.enabledSites': ['https://example.com/*', 'https://other.example/*'] } });
  h.tabs.set(4, { id: 4, url: 'https://other.example/reading', status: 'complete' });
  await h.tools.reconcile();
  assert.equal(h.registrations.length, 2);
  await h.tools.disableRevokedSites();
  assert.equal(h.messages.length, 0, 'No disable message is sent while configured sites remain authorized');
  h.permissions.delete('https://example.com/*');
  await h.tools.reconcile(); await h.tools.disableRevokedSites();
  assert.deepEqual(h.registrations.flatMap(item => item.matches), ['https://other.example/*']);
  assert.equal(h.messages.length, 2);
  for (const { message } of h.messages) {
    assert.equal(message.type, 'MINDNOTE_DISABLE_SITE');
    assert.deepEqual(message.origins, ['https://example.com/*']);
  }
  assert.equal(h.permissions.has('https://other.example/*'), true);
  assert.equal(h.permissions.has('https://api.telegram.org/*'), true);
});

test('opening a source without host access uses encoded text fragments and no injection', async () => {
  const h = await harness();
  const note = await h.repository.addNote({ text: 'Giữ & nhớ', url: 'https://example.com/article', anchor: { version: 1, exact: 'Giữ & nhớ', prefix: '', suffix: '' } });
  const result = await h.tools.openSource(note.id, null);
  assert.equal(result.mode, 'text_fragment'); assert.equal(h.injections.length, 0);
  assert.equal(decodeURIComponent(h.created[0].url.split(':~:text=')[1]), 'Giữ & nhớ');
});

test('ambiguous source locations are reported as source-only rather than located', async () => {
  const h = await harness({ allowed: ['https://example.com/*'], locateStatus: 'ambiguous' });
  const note = await h.repository.addNote({ text: 'Một đoạn lặp', url: 'https://example.com/article', anchor: { version: 1, exact: 'Một đoạn lặp', prefix: '', suffix: '' } });
  const result = await h.tools.openSource(note.id, null);
  assert.deepEqual(result, { mode: 'source', status: 'ambiguous' });
  assert.equal(h.injections.length, 1); assert.equal(h.messages[0].message.type, 'MINDNOTE_LOCATE');
  await assert.rejects(h.tools.openSource(note.id, 'another-user'), /Tài khoản/);
});

test('runtime dispatch rejects trusted APIs from web content even when sender has our extension ID', async () => {
  const h = await harness({ stored: { [NOTES_KEY]: [], [SETTINGS_KEY]: { telegram: { botToken: 'DO_NOT_LEAK', chatId: '1' } } } });
  const previousChrome = globalThis.chrome, previousFetch = globalThis.fetch;
  let networkRequests = 0;
  Object.assign(h.api.runtime, { onMessage: event(), onInstalled: event(), onStartup: event() });
  h.api.contextMenus = { onClicked: event(), async removeAll() {}, create() {} };
  h.api.commands = { onCommand: event() };
  h.api.alarms = { onAlarm: event(), async create() {}, async clear() {} };
  h.api.action = { async setBadgeBackgroundColor() {}, async setBadgeText() {}, async setTitle() {} };
  globalThis.chrome = h.api;
  globalThis.fetch = async () => { networkRequests++; throw new Error('No network expected'); };
  try {
    await import(`../background.js?page-tools-security=${crypto.randomUUID()}`);
    const listener = [...h.api.runtime.onMessage.listeners][0];
    const request = (message, sender) => new Promise(resolve => { if (!listener(message, sender, resolve)) resolve({ ignored: true }); });
    const trusted = await request({ type: 'GET_STATE' }, { id: h.api.runtime.id, url: h.api.runtime.getURL('popup.html') });
    assert.equal(trusted.ok, true); assert.equal(trusted.settings.telegram.botToken, 'DO_NOT_LEAK');
    for (const type of ['GET_STATE', 'ACCOUNT_LOGIN', 'SAVE_SETTINGS', 'UPDATE_NOTE', 'SET_PAGE_TOOLS']) {
      const result = await request({ type, email: 'attacker@example.com', password: 'NotARealPassword' }, h.sender);
      assert.equal(result.ok, false); assert.equal(JSON.stringify(result).includes('DO_NOT_LEAK'), false);
    }
    const spoofed = await request({ type: 'GET_STATE' }, { ...h.sender, url: `https://example.com/?next=${h.api.runtime.getURL('popup.html')}` });
    assert.equal(spoofed.ok, false);
    assert.deepEqual(await request({ type: 'GET_STATE' }, { ...h.sender, id: 'other-extension' }), { ignored: true });
    assert.equal(networkRequests, 0);
  } finally { globalThis.chrome = previousChrome; globalThis.fetch = previousFetch; }
});
