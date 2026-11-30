import assert from 'node:assert/strict';
import test from 'node:test';
import { NOTES_KEY, SETTINGS_KEY } from '../lib/model.js';

const extensionId = 'mindnote-test-extension';
const telegram = { botToken: '123456:TEST_ONLY_NOT_A_REAL_TOKEN_1234567890', chatId: '123456789' };
let nextHarnessId = 0;

function event() {
  const listeners = [];
  return { listeners, addListener(listener) { listeners.push(listener); } };
}

async function createHarness({ stored = {}, permission = false, selected = null, fetchImpl } = {}) {
  const savedChrome = globalThis.chrome;
  const savedFetch = globalThis.fetch;
  const state = structuredClone(stored);
  const alarms = new Map();
  const injections = [];
  const tabs = [{ id: 3, title: 'Trang đang đọc', url: 'https://example.com/article' }];
  let allowed = permission;
  globalThis.chrome = {
    storage: {
      local: {
        async setAccessLevel() {},
        async get(keys) { return structuredClone(Object.fromEntries(keys.filter(key => key in state).map(key => [key, state[key]]))); },
        async set(values) { Object.assign(state, structuredClone(values)); },
      },
    },
    runtime: {
      id: extensionId,
      onMessage: event(), onInstalled: event(), onStartup: event(),
      getURL(path) { return `chrome-extension://${extensionId}/${path}`; },
    },
    contextMenus: { onClicked: event(), async removeAll() {}, create() {} },
    commands: { onCommand: event() },
    alarms: {
      onAlarm: event(),
      async create(name, details) { alarms.set(name, details); },
      async clear(name) { return alarms.delete(name); },
    },
    action: { async setBadgeBackgroundColor() {}, async setBadgeText() {}, async setTitle() {} },
    permissions: { async contains() { return allowed; } },
    tabs: { async query() { return tabs; }, async create() {} },
    scripting: {
      async executeScript(details) {
        injections.push(details);
        return [{ result: selected }];
      },
    },
  };
  globalThis.fetch = fetchImpl ?? (async () => { throw new Error('Unexpected network request in test'); });
  await import(`../background.js?background-test=${++nextHarnessId}`);
  const listener = globalThis.chrome.runtime.onMessage.listeners[0];
  const contextMenuListener = globalThis.chrome.contextMenus.onClicked.listeners[0];
  return {
    state, alarms, injections,
    clickContextMenu(info, tab) { contextMenuListener(info, tab); },
    setPermission(value) { allowed = value; },
    request(message, sender = { id: extensionId }) {
      return new Promise((resolve, reject) => {
        try {
          const accepted = listener(message, sender, resolve);
          if (!accepted) resolve({ ignored: true });
        } catch (error) { reject(error); }
      });
    },
    restore() { globalThis.chrome = savedChrome; globalThis.fetch = savedFetch; },
  };
}

async function waitFor(check) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (check()) return;
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.fail('Background operation did not reach the expected state');
}

test('runtime ignores requests from another extension', async () => {
  const harness = await createHarness();
  try {
    assert.deepEqual(await harness.request({ type: 'SAVE_NOTE', text: 'Không được lưu' }, { id: 'another-extension' }), { ignored: true });
    assert.equal(harness.state[NOTES_KEY], undefined);
  } finally { harness.restore(); }
});

test('captures current selection and preserves source metadata without URL credentials', async () => {
  const harness = await createHarness({ selected: {
    text: '  Đoạn cần ghi nhớ  ', title: 'Bài viết hay', url: 'https://username:password@example.com/article#section',
  } });
  try {
    const response = await harness.request({ type: 'SAVE_SELECTION' });
    assert.equal(response.ok, true);
    assert.equal(response.note.text, 'Đoạn cần ghi nhớ');
    assert.equal(response.note.title, 'Bài viết hay');
    assert.equal(response.note.url, 'https://example.com/article#section');
    assert.equal(harness.state[NOTES_KEY].length, 1);
    assert.equal(harness.injections[0].target.tabId, 3);
  } finally { harness.restore(); }
});

test('registered context menu listener saves selected text with frame source and stays local by default', async () => {
  let requests = 0;
  const harness = await createHarness({ fetchImpl: async () => {
    requests += 1;
    throw new Error('Context-menu saves must stay local by default');
  } });
  try {
    harness.clickContextMenu({
      menuItemId: 'mindnote-save-selection',
      selectionText: '  Nội dung được chọn trong khung chat  ',
      frameUrl: 'https://chat.example.com/conversation/42',
      pageUrl: 'https://example.com/outer-page',
    }, { id: 9, title: 'Cuộc trò chuyện cần ghi nhớ', url: 'https://example.com/tab-url' });
    await waitFor(() => harness.state[NOTES_KEY]?.length === 1);
    await new Promise(resolve => setImmediate(resolve));
    const note = harness.state[NOTES_KEY][0];
    assert.equal(note.text, 'Nội dung được chọn trong khung chat');
    assert.equal(note.title, 'Cuộc trò chuyện cần ghi nhớ');
    assert.equal(note.url, 'https://chat.example.com/conversation/42');
    assert.equal(note.delivery.telegram.status, 'not_requested');
    assert.equal(requests, 0);
  } finally { harness.restore(); }
});

test('empty selection returns an actionable error and creates no note', async () => {
  const harness = await createHarness({ selected: { text: '   ', title: 'Trang', url: 'https://example.com/' } });
  try {
    const response = await harness.request({ type: 'SAVE_SELECTION' });
    assert.equal(response.ok, false);
    assert.match(response.error, /bôi đen/);
    assert.equal(harness.state[NOTES_KEY], undefined);
  } finally { harness.restore(); }
});

test('a capture refusal cannot be rescued by context-menu fallback text', async () => {
  const harness = await createHarness({ selected: { text: '', blocked: true } });
  try {
    harness.clickContextMenu({ menuItemId: 'mindnote-save-selection', selectionText: 'private draft', pageUrl: 'https://example.com/article' }, { id: 3, title: 'Trang', url: 'https://example.com/article' });
    await new Promise(resolve => setImmediate(resolve));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(harness.state[NOTES_KEY], undefined);
    const selection = await harness.request({ type: 'SAVE_SELECTION' });
    assert.equal(selection.ok, false); assert.match(selection.error, /mật khẩu|đang soạn/);
  } finally { harness.restore(); }
});

test('concurrent runtime saves keep every note', async () => {
  const harness = await createHarness();
  try {
    const responses = await Promise.all(Array.from({ length: 15 }, (_, index) => harness.request({ type: 'SAVE_NOTE', text: `Ghi chú ${index}` })));
    assert.ok(responses.every(response => response.ok));
    assert.equal(harness.state[NOTES_KEY].length, 15);
    assert.equal(new Set(harness.state[NOTES_KEY].map(note => note.id)).size, 15);
  } finally { harness.restore(); }
});

test('Telegram settings require origin permission and retain defaults on rejection', async () => {
  const harness = await createHarness();
  try {
    const denied = await harness.request({ type: 'SAVE_SETTINGS', settings: { defaultDestination: 'telegram', telegram } });
    assert.equal(denied.ok, false);
    assert.match(denied.error, /quyền/);
    assert.ok(!denied.error.includes(telegram.botToken));
    assert.equal(harness.state[SETTINGS_KEY], undefined);
    harness.setPermission(true);
    const saved = await harness.request({ type: 'SAVE_SETTINGS', settings: { defaultDestination: 'telegram', telegram } });
    assert.equal(saved.ok, true);
    assert.equal(harness.state[SETTINGS_KEY].telegram.chatId, telegram.chatId);
    assert.equal(harness.state[SETTINGS_KEY].defaultDestination, 'telegram');
  } finally { harness.restore(); }
});

test('chat discovery is permission-gated and uses the submitted bot token to return chat identities only', async () => {
  const calls = [];
  const storedTelegram = { botToken: '654321:STORED_TEST_TOKEN_NOT_REAL_1234567890', chatId: '987654321' };
  const harness = await createHarness({
    stored: { [SETTINGS_KEY]: { defaultDestination: 'local', telegram: storedTelegram } },
    fetchImpl: async (url, request) => {
      calls.push({ url, request });
      return {
        ok: true, status: 200,
        json: async () => ({ ok: true, result: [{
          update_id: 12,
          message: {
            text: 'Nội dung riêng không cần trả về giao diện',
            chat: { id: 123, type: 'private', first_name: 'An', last_name: 'Nguyễn', username: 'an_test', extra: 'omitted' },
          },
        }] }),
      };
    },
  });
  try {
    const message = { type: 'GET_TELEGRAM_CHATS', telegram: { botToken: telegram.botToken } };
    const denied = await harness.request(message);
    assert.equal(denied.ok, false);
    assert.match(denied.error, /quyền/);
    assert.equal(calls.length, 0);
    harness.setPermission(true);
    const response = await harness.request(message);
    assert.deepEqual(response, { ok: true, chats: [{ id: '123', title: 'An Nguyễn', type: 'private' }] });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, `https://api.telegram.org/bot${telegram.botToken}/getUpdates`);
    assert.deepEqual(JSON.parse(calls[0].request.body), { limit: 100, timeout: 0 });
    assert.deepEqual(harness.state[SETTINGS_KEY].telegram, storedTelegram);
    assert.ok(!JSON.stringify(response).includes(telegram.botToken));
  } finally { harness.restore(); }
});

test('revoked Telegram permission preserves new note locally with failed delivery status', async () => {
  let requests = 0;
  const harness = await createHarness({
    stored: { [SETTINGS_KEY]: { defaultDestination: 'telegram', telegram } },
    fetchImpl: async () => { requests += 1; throw new Error('Unexpected'); },
  });
  try {
    const response = await harness.request({ type: 'SAVE_NOTE', text: 'Vẫn lưu trên máy' });
    assert.equal(response.ok, true);
    assert.equal(response.note.delivery.telegram.status, 'failed');
    assert.match(response.note.delivery.telegram.error, /quyền/);
    assert.equal(harness.state[NOTES_KEY][0].text, 'Vẫn lưu trên máy');
    assert.equal(requests, 0);
  } finally { harness.restore(); }
});

test('explicit Telegram delivery marks sent and repeated send does not duplicate it', async () => {
  let requests = 0;
  const harness = await createHarness({
    permission: true,
    stored: { [SETTINGS_KEY]: { defaultDestination: 'local', telegram } },
    fetchImpl: async () => {
      requests += 1;
      return { ok: true, status: 200, json: async () => ({ ok: true, result: { message_id: requests } }) };
    },
  });
  try {
    const { note } = await harness.request({ type: 'SAVE_NOTE', text: 'Gửi khi được chọn' });
    assert.equal(requests, 0);
    assert.equal((await harness.request({ type: 'SEND_TELEGRAM', id: note.id })).ok, true);
    await waitFor(() => harness.state[NOTES_KEY][0].delivery.telegram.status === 'sent');
    assert.equal(harness.state[NOTES_KEY][0].delivery.telegram.attempts, 1);
    assert.ok(harness.state[NOTES_KEY][0].delivery.telegram.sentAt);
    assert.equal((await harness.request({ type: 'SEND_TELEGRAM', id: note.id })).ok, true);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(requests, 1);
  } finally { harness.restore(); }
});

test('delivery errors keep notes and never persist bot tokens from transport errors', async () => {
  const harness = await createHarness({
    permission: true,
    stored: { [SETTINGS_KEY]: { defaultDestination: 'telegram', telegram } },
    fetchImpl: async () => { throw new Error(`Failed at https://api.telegram.org/bot${telegram.botToken}/sendMessage`); },
  });
  try {
    const response = await harness.request({ type: 'SAVE_NOTE', text: 'Ghi chú quan trọng' });
    assert.equal(response.ok, true);
    await waitFor(() => harness.state[NOTES_KEY][0].delivery.telegram.status === 'failed');
    const storedNote = harness.state[NOTES_KEY][0];
    assert.equal(storedNote.text, 'Ghi chú quan trọng');
    assert.ok(!JSON.stringify(storedNote).includes(telegram.botToken));
    assert.ok(!storedNote.delivery.telegram.error.includes('api.telegram.org'));
  } finally { harness.restore(); }
});

test('concurrent send requests for the same note produce a single Telegram message', async () => {
  let requests = 0;
  const harness = await createHarness({
    permission: true,
    stored: { [SETTINGS_KEY]: { defaultDestination: 'local', telegram } },
    fetchImpl: async () => {
      requests += 1;
      await new Promise(resolve => setImmediate(resolve));
      return { ok: true, status: 200, json: async () => ({ ok: true, result: { message_id: requests } }) };
    },
  });
  try {
    const { note } = await harness.request({ type: 'SAVE_NOTE', text: 'Chỉ gửi một lần' });
    const responses = await Promise.all(Array.from({ length: 15 }, () => harness.request({ type: 'SEND_TELEGRAM', id: note.id })));
    assert.ok(responses.every(response => response.ok));
    await waitFor(() => harness.state[NOTES_KEY][0].delivery.telegram.status === 'sent');
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(requests, 1);
    assert.equal(harness.state[NOTES_KEY][0].delivery.telegram.attempts, 1);
  } finally { harness.restore(); }
});

test('worker restart marks interrupted sends as failed rather than resending silently', async () => {
  const harness = await createHarness({ stored: { [NOTES_KEY]: [{
    id: 'previous-note', text: 'Đang gửi trước khi tắt', title: 'Ghi chú', url: '', tags: [], comment: '',
    delivery: { telegram: { status: 'sending', attempts: 1 } },
  }] } });
  try {
    const response = await harness.request({ type: 'GET_STATE' });
    assert.equal(response.ok, true);
    assert.equal(response.notes[0].delivery.telegram.status, 'failed');
    assert.match(response.notes[0].delivery.telegram.error, /gián đoạn/);
    assert.match(response.notes[0].delivery.telegram.error, /trùng/);
  } finally { harness.restore(); }
});
