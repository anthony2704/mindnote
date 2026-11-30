import { createRepository, normalizeSettings, UserError } from './lib/model.js';
import { validateTelegramConfig, sendTelegramNote, sendTelegramTest, getTelegramChats } from './lib/telegram.js';
import { createAccountClient, getAccountPermissionOrigin } from './lib/account-client.js';
import { createPageTools } from './lib/page-tools.js';

const repository = createRepository(chrome.storage.local);
const accountClient = createAccountClient();
const pageTools = createPageTools({ api: chrome, repository, saveNote,
  updateNote: async (id, patch, expectedAccountId) => { const note = await repository.updateNote(id, patch, expectedAccountId); await scheduleAccountSync(); return note; } });
const MENU_SAVE = 'mindnote-save-selection';
const DELIVERY_ALARM = 'mindnote-delivery';
const SYNC_ALARM = 'mindnote-account-sync';
let deliveryTask = null;
let queueTask = Promise.resolve();
let syncTask = null;
let identityTask = Promise.resolve();

const ready = (async () => {
  await chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });
  const { notes } = await repository.getState();
  for (const note of notes) {
    if (note.delivery?.telegram?.status === 'sending') {
      await repository.updateDelivery(note.id, {
        status: 'failed',
        error: 'Lần gửi trước bị gián đoạn. Hãy kiểm tra Telegram trước khi gửi lại để tránh trùng tin.',
      });
    }
  }
  const credentials = await repository.getCredentials();
  if (credentials?.syncStatus === 'syncing') await repository.setSyncStatus(credentials.user.id, { syncStatus: 'pending' }, credentials.token);
})();

function errorMessage(error) {
  if (error instanceof UserError || error?.name === 'TelegramDeliveryError' || error?.name === 'AccountApiError') return error.message;
  return 'Không thể hoàn tất thao tác. Ghi chú đã lưu vẫn nằm trong thư viện; hãy thử lại.';
}

async function setupMenu() {
  await chrome.contextMenus.removeAll();
  chrome.contextMenus.create({ id: MENU_SAVE, title: 'Lưu vào MindNote', contexts: ['selection'] });
}

async function showFeedback(tabId, message, failed = false) {
  await chrome.action.setBadgeBackgroundColor({ color: failed ? '#a23934' : '#285c45' });
  await chrome.action.setBadgeText({ text: failed ? '!' : '✓' });
  await chrome.action.setTitle({ title: `MindNote — ${message}` });
  await chrome.alarms.create('mindnote-clear-badge', { when: Date.now() + 5000 });
  if (!tabId) return;
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      func: (text, isError) => {
        const host = document.createElement('div');
        const root = host.attachShadow({ mode: 'closed' });
        const toast = document.createElement('div');
        toast.textContent = text;
        toast.style.cssText = `position:fixed;bottom:28px;right:28px;max-width:min(420px,85vw);background:${isError ? '#853f36' : '#244e3b'};color:white;padding:15px 22px;border-radius:14px;font:14px/1.5 system-ui,sans-serif;box-shadow:0 8px 36px #0003;`;
        root.append(toast);
        host.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483647;';
        document.documentElement.append(host);
        setTimeout(() => host.remove(), 4200);
      },
      args: [message, failed],
    });
  } catch { /* Some browser pages disallow injection; the badge still confirms the save. */ }
}

async function telegramAllowed() {
  return chrome.permissions.contains({ origins: ['https://api.telegram.org/*'] });
}

function queueTelegram(id, expectedAccountId = undefined) {
  const result = queueTask.then(() => enqueueTelegram(id, expectedAccountId));
  queueTask = result.catch(() => {});
  return result;
}

async function enqueueTelegram(id, expectedAccountId) {
  const { notes, settings, account } = await repository.getState();
  if (expectedAccountId !== undefined && (account.user?.id || null) !== expectedAccountId) throw new UserError('Tài khoản đã thay đổi. Hãy chọn lại ghi chú cần gửi.');
  validateTelegramConfig(settings.telegram);
  if (!await telegramAllowed()) throw new UserError('Hãy cấp quyền kết nối Telegram trong phần Cài đặt.');
  const existing = notes.find(note => note.id === id);
  if (!existing) throw new UserError('Ghi chú này không còn trong thư viện.');
  const status = existing.delivery?.telegram?.status;
  if (status === 'sending' || status === 'pending' || status === 'sent') return existing;
  const note = await repository.updateDelivery(id, { status: 'pending', error: '' }, account.user?.id || null);
  if (!note) throw new UserError('Tài khoản đã thay đổi. Hãy chọn lại ghi chú cần gửi.');
  await chrome.alarms.create(DELIVERY_ALARM, { delayInMinutes: 0.5 });
  void drainDeliveryQueue().catch(() => {});
  return note;
}

async function saveNote(input, tabId) {
  const before = await repository.getState();
  const scope = before.account.user?.id || null;
  let note = await repository.addNote({ ...input, expectedAccountId: input.expectedAccountId === undefined ? scope : input.expectedAccountId });
  const { settings } = before;
  if (settings.defaultDestination === 'telegram') {
    try { note = await queueTelegram(note.id, scope); }
    catch (error) {
      note = await repository.updateDelivery(note.id, { status: 'failed', error: errorMessage(error) }, scope) || note;
    }
  }
  if (tabId) await showFeedback(tabId, 'Đã lưu vào MindNote');
  await scheduleAccountSync();
  return note;
}

async function captureSelection(expectedAccountId = undefined) {
  const initial = await repository.getState();
  const scope = expectedAccountId === undefined ? initial.account.user?.id || null : expectedAccountId;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) throw new UserError('Không tìm thấy trang đang mở.');
  let results;
  try {
    results = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: async root => { const { captureSelection } = await import(root + 'content/capture.js'); return captureSelection(document); },
      args: [chrome.runtime.getURL('')],
    });
  } catch {
    throw new UserError('Trang này không cho phép lấy văn bản. Hãy thử chuột phải trên đoạn bôi đen hoặc dán vào Ghi chú nhanh.');
  }
  const selected = results[0]?.result;
  if (selected?.blocked) throw new UserError('MindNote không lấy mật khẩu hoặc nội dung đang soạn. Hãy chọn văn bản đã hiển thị trên trang.');
  if (!selected?.text?.trim()) throw new UserError('Chưa có văn bản được chọn. Hãy bôi đen rồi thử lại, hoặc dùng chuột phải → Lưu vào MindNote.');
  return saveNote({ ...selected, expectedAccountId: scope }, tab.id);
}

function drainDeliveryQueue() {
  if (deliveryTask) return deliveryTask;
  deliveryTask = (async () => {
    await ready;
    while (true) {
      const { notes, settings, account } = await repository.getState();
      const scope = account.user?.id || null;
      const note = [...notes].reverse().find(item => item.delivery?.telegram?.status === 'pending');
      if (!note) break;
      const currentNote = await repository.updateDelivery(note.id, {
        status: 'sending', attempts: (note.delivery.telegram.attempts || 0) + 1, error: '',
      }, scope);
      if (!currentNote) continue;
      try {
        if (!await telegramAllowed()) throw new UserError('Quyền kết nối Telegram đã bị tắt. Hãy bật lại trong Cài đặt.');
        const result = await sendTelegramNote(currentNote, settings.telegram);
        await repository.updateDelivery(note.id, { status: 'sent', sentAt: result.sentAt, error: '' }, scope);
      } catch (error) {
        await repository.updateDelivery(note.id, { status: 'failed', error: errorMessage(error) }, scope);
      }
    }
    // Leave the one-shot fallback alarm armed: clearing it here could erase an
    // alarm just created by another save at the end of this queue drain.
  })().finally(() => { deliveryTask = null; });
  return deliveryTask;
}

async function accountAllowed() {
  return chrome.permissions.contains({ origins: [getAccountPermissionOrigin()] });
}

async function scheduleAccountSync() {
  const session = await repository.getCredentials();
  if (!session?.token) return;
  await chrome.alarms.create(SYNC_ALARM, { periodInMinutes: 1 });
  void synchronizeAccount().catch(() => {});
}

function synchronizeAccount() {
  if (syncTask) return syncTask;
  syncTask = (async () => {
    await ready;
    const first = await repository.getSyncSnapshot();
    if (!first) throw new UserError('Đăng nhập để đồng bộ ghi chú. Bạn vẫn có thể lưu trên máy.');
    try {
      if (!await accountAllowed()) throw new UserError('Hãy cấp quyền kết nối dịch vụ đồng bộ trong phần Tài khoản.');
      await repository.setSyncStatus(first.session.user.id, { syncStatus: 'syncing', error: '' }, first.session.token);
      for (let batch = 0; batch < 10; batch++) {
        const snapshot = batch === 0 ? first : await repository.getSyncSnapshot();
        if (!snapshot || snapshot.session.token !== first.session.token) break;
        const response = await accountClient.sync(snapshot.session.token, snapshot.changes);
        const remaining = await repository.applySync(snapshot, response);
        if (remaining === null || remaining === 0) break;
      }
      return (await repository.getState()).account;
    } catch (error) {
      await repository.setSyncStatus(first.session.user.id, {
        syncStatus: error?.status === 401 ? 'auth_required' : 'error',
        ...(error?.status === 401 ? { token: '' } : {}), error: errorMessage(error),
      }, first.session.token);
      throw error;
    }
  })().finally(() => { syncTask = null; });
  return syncTask;
}

function accountOperation(operation) {
  const result = identityTask.then(operation);
  identityTask = result.catch(() => {});
  return result;
}

async function authenticate(message) {
  if (!await accountAllowed()) throw new UserError('Hãy cho phép kết nối dịch vụ đồng bộ khi đăng nhập.');
  const current = await repository.getCredentials();
  if (current?.token) throw new UserError('Bạn đã đăng nhập. Hãy đăng xuất trước khi chuyển tài khoản.');
  const credentials = await accountClient[message.type === 'ACCOUNT_REGISTER' ? 'register' : 'login']({ email: message.email, password: message.password });
  await repository.activateAccount(credentials, { importGuestNotes: message.importGuestNotes === true });
  await scheduleAccountSync();
  return { ok: true, account: (await repository.getState()).account };
}

async function handleMessage(message) {
  await ready;
  switch (message?.type) {
    case 'GET_STATE': return { ok: true, ...await repository.getState() };
    case 'GET_PAGE_ACCESS': return { ok: true, pageAccess: await pageTools.getAccess() };
    case 'SET_PAGE_TOOLS': return { ok: true, pageAccess: await pageTools.setEnabled(message.tabId, message.enabled === true) };
    case 'OPEN_PAGE_SIDEBAR': return { ok: true, ...await pageTools.openSidebar() };
    case 'OPEN_NOTE_SOURCE': return { ok: true, ...await pageTools.openSource(message.id, message.expectedAccountId) };
    case 'SAVE_SELECTION': return { ok: true, note: await captureSelection(message.expectedAccountId) };
    case 'SAVE_NOTE': return { ok: true, note: await saveNote(message.note || message) };
    case 'UPDATE_NOTE': {
      const note = await repository.updateNote(message.id, message.patch || {}, message.expectedAccountId);
      await scheduleAccountSync(); return { ok: true, note };
    }
    case 'DELETE_NOTE': await repository.deleteNote(message.id, message.expectedAccountId); await scheduleAccountSync(); return { ok: true };
    case 'IMPORT_NOTES': {
      const result = await repository.importNotes(message.notes, message.expectedAccountId);
      await scheduleAccountSync(); return { ok: true, ...result };
    }
    case 'ACCOUNT_REGISTER': case 'ACCOUNT_LOGIN': return accountOperation(() => authenticate(message));
    case 'ACCOUNT_SYNC': return { ok: true, account: await synchronizeAccount() };
    case 'ACCOUNT_IMPORT_GUEST': return accountOperation(async () => {
      await repository.importGuestNotes(message.expectedAccountId); await scheduleAccountSync();
      return { ok: true, account: (await repository.getState()).account };
    });
    case 'ACCOUNT_LOGOUT': return accountOperation(async () => {
      const credentials = await repository.getCredentials();
      await repository.clearAccount(); await chrome.alarms.clear(SYNC_ALARM);
      if (credentials?.token) void accountClient.logout(credentials.token).catch(() => {});
      return { ok: true, account: (await repository.getState()).account };
    });
    case 'SEND_TELEGRAM': return { ok: true, note: await queueTelegram(message.id, message.expectedAccountId) };
    case 'SAVE_SETTINGS': {
      const settings = normalizeSettings(message.settings);
      if (settings.telegram.botToken || settings.telegram.chatId || settings.defaultDestination === 'telegram') {
        settings.telegram = validateTelegramConfig(settings.telegram);
        if (!await telegramAllowed()) throw new UserError('Hãy cấp quyền kết nối Telegram trước khi lưu cấu hình.');
      }
      return { ok: true, settings: await repository.saveSettings(settings, message.expectedAccountId) };
    }
    case 'TEST_TELEGRAM': {
      if (!await telegramAllowed()) throw new UserError('Hãy cấp quyền kết nối Telegram trước khi gửi thử.');
      await sendTelegramTest(message.telegram);
      return { ok: true };
    }
    case 'GET_TELEGRAM_CHATS': {
      if (!await telegramAllowed()) throw new UserError('Hãy cấp quyền kết nối Telegram trước khi tìm cuộc trò chuyện.');
      return { ok: true, chats: await getTelegramChats(message.telegram) };
    }
    default: throw new UserError('Thao tác không được hỗ trợ.');
  }
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.id !== chrome.runtime.id) return false;
  const extensionUrl = chrome.runtime.getURL('');
  const trusted = sender.url ? sender.url.startsWith(extensionUrl) : !sender.tab;
  const operation = trusted ? handleMessage(message) : ready.then(() => pageTools.handleContentMessage(message, sender));
  operation.then(respond).catch(error => respond({ ok: false, error: errorMessage(error) }));
  return true;
});

chrome.runtime.onInstalled.addListener(() => {
  void ready.then(setupMenu).then(() => drainDeliveryQueue()).catch(() => {});
  void ready.then(scheduleAccountSync).catch(() => {});
  void ready.then(() => pageTools.reconcile()).catch(() => {});
});
chrome.runtime.onStartup.addListener(() => {
  void ready.then(setupMenu).then(() => drainDeliveryQueue()).catch(() => {});
  void ready.then(scheduleAccountSync).catch(() => {});
  void ready.then(() => pageTools.reconcile()).catch(() => {});
});
chrome.permissions.onAdded?.addListener(() => { void pageTools.reconcile().catch(() => {}); });
chrome.permissions.onRemoved?.addListener(() => { void pageTools.reconcile().then(() => pageTools.disableRevokedSites()).then(() => pageTools.notifyAll()).catch(() => {}); });
chrome.storage.onChanged?.addListener((changes, area) => {
  if (area === 'local' && Object.keys(changes).some(key => key.startsWith('mindnote.notes') || key === 'mindnote.account')) pageTools.notifyAll();
});
chrome.tabs.onUpdated?.addListener((tabId, change) => {
  if (change.status === 'complete') void ready.then(() => pageTools.restoreForTab(tabId)).catch(() => {});
});
chrome.tabs.onRemoved?.addListener(tabId => { void pageTools.forgetTab(tabId).catch(() => {}); });
chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId !== MENU_SAVE) return;
  void ready.then(async () => {
    const state = await repository.getState();
    const scope = state.account.user?.id || null;
    let input = { text: info.selectionText, title: tab?.title, url: info.frameUrl || info.pageUrl || tab?.url };
    let blocked = false;
    try {
      const captured = await chrome.scripting.executeScript({ target: { tabId: tab.id, ...(info.frameId ? { frameIds: [info.frameId] } : {}) },
        func: async (root, fallbackText) => { const { captureSelection } = await import(root + 'content/capture.js'); return captureSelection(document, { fallbackText }); },
        args: [chrome.runtime.getURL(''), info.selectionText] });
      const selected = captured[0]?.result;
      blocked = selected?.blocked === true;
      if (selected?.text && selected.text.replace(/\s+/g, ' ').trim() === String(info.selectionText || '').replace(/\s+/g, ' ').trim()) input = { ...input, ...selected };
    } catch { /* The browser still supplies selected text when a frame disallows rich capture. */ }
    if (blocked) throw new UserError('MindNote không lấy mật khẩu hoặc nội dung đang soạn. Hãy chọn văn bản đã hiển thị trên trang.');
    return saveNote({ ...input, expectedAccountId: scope }, tab?.id);
  })
    .catch(error => showFeedback(tab?.id, errorMessage(error), true));
});
chrome.commands.onCommand.addListener(command => {
  if (command === 'open-library') void chrome.tabs.create({ url: chrome.runtime.getURL('library.html') });
  if (command === 'save-selection') void ready.then(captureSelection).catch(error => showFeedback(null, errorMessage(error), true));
});
chrome.alarms.onAlarm.addListener(alarm => {
  if (alarm.name === DELIVERY_ALARM) void drainDeliveryQueue().catch(() => {});
  if (alarm.name === SYNC_ALARM) void synchronizeAccount().catch(() => {});
  if (alarm.name === 'mindnote-clear-badge') {
    void chrome.action.setBadgeText({ text: '' });
    void chrome.action.setTitle({ title: 'MindNote — Lưu điều đáng nhớ' });
  }
});
