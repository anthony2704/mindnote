import { getAccountPermissionOrigin } from './lib/account-client.js';

const $ = (id) => document.getElementById(id);
const TELEGRAM_ORIGIN = 'https://api.telegram.org/*';
let loaded = false;
let busy = false;
let accountBusy = false;
let accountState = null;
let authMode = 'login';
let reauthenticating = false;
let accountRefreshVersion = 0;
let settingsAccountId;
let settingsBaseline = '';
let settingsDirty = false;
let settingsScopeChanged = false;

function settingsSnapshot() {
  return JSON.stringify({
    destination: $('default-destination').value,
    enabled: $('telegram-enabled').checked,
    botToken: $('bot-token').value,
    chatId: $('chat-id').value,
  });
}

function trackSettingsEdits() {
  if (loaded && settingsAccountId !== undefined) settingsDirty = settingsSnapshot() !== settingsBaseline;
}

function loadConnectionSettings(settings, accountId) {
  const telegram = settings?.telegram || {};
  $('default-destination').value = settings?.defaultDestination === 'telegram' ? 'telegram' : 'local';
  $('bot-token').value = telegram.botToken || '';
  $('chat-id').value = telegram.chatId || '';
  $('telegram-enabled').checked = Boolean(telegram.botToken || telegram.chatId || settings?.defaultDestination === 'telegram');
  // Never carry a revealed token into another account's settings view.
  $('bot-token').type = 'password';
  $('toggle-token').textContent = 'Hiện';
  $('toggle-token').setAttribute('aria-label', 'Hiện bot token');
  $('toggle-token').setAttribute('aria-pressed', 'false');
  $('advanced-connections').open = settings?.defaultDestination === 'telegram';
  $('discovered-chats').replaceChildren();
  $('chat-discovery').hidden = true;
  updateTelegramVisibility();
  settingsAccountId = accountId;
  settingsDirty = false;
  settingsScopeChanged = false;
  settingsBaseline = settingsSnapshot();
  $('reload-connections').hidden = true;
  setBusy(busy);
}

function reconcileConnectionScope(settings, account) {
  const nextAccountId = account?.user?.id || null;
  if (settingsScopeChanged) return;
  if (settingsAccountId !== undefined && nextAccountId !== settingsAccountId && (settingsDirty || busy)) {
    settingsScopeChanged = true;
    $('advanced-connections').open = true;
    showStatus('Tài khoản đã thay đổi trong khi bạn đang chỉnh sửa kết nối. Cài đặt chưa lưu được giữ ở đây. Hãy tải lại trang để mở đúng cài đặt của tài khoản hiện tại.', 'error');
    $('reload-connections').hidden = false;
    setBusy(busy);
    return;
  }
  if (settingsAccountId === undefined || nextAccountId !== settingsAccountId) {
    loadConnectionSettings(settings, nextAccountId);
    $('settings-status').hidden = true;
  }
}

const syncLabels = {
  local: 'Đang lưu trên máy',
  idle: 'Đã đồng bộ',
  pending: 'Đang chờ đồng bộ',
  syncing: 'Đang đồng bộ…',
  error: 'Chưa đồng bộ được',
  auth_required: 'Cần đăng nhập lại',
};

function showAccountStatus(message, kind = 'success') {
  const status = $('account-status');
  status.textContent = message;
  status.dataset.kind = kind;
  status.hidden = false;
}

function setAccountBusy(value) {
  accountBusy = value;
  const unavailable = !loaded || accountBusy;
  $('account-fields').disabled = unavailable || accountState?.configured === false;
  for (const id of ['auth-login-tab', 'auth-register-tab', 'account-logout', 'reauthenticate', 'import-existing-button']) $(id).disabled = unavailable;
  $('sync-now').disabled = unavailable || !accountState?.authenticated || accountState?.syncStatus === 'syncing';
}

function setAuthMode(mode, focus = false) {
  authMode = mode;
  const register = mode === 'register';
  for (const [id, selected] of [['auth-login-tab', !register], ['auth-register-tab', register]]) {
    $(id).setAttribute('aria-selected', String(selected));
    $(id).tabIndex = selected ? 0 : -1;
  }
  $('account-form').setAttribute('aria-labelledby', register ? 'auth-register-tab' : 'auth-login-tab');
  $('account-password').autocomplete = register ? 'new-password' : 'current-password';
  $('account-submit').textContent = register ? 'Tạo tài khoản →' : 'Đăng nhập →';
  $('auth-caption').textContent = register
    ? 'Tạo tài khoản riêng để giữ và đồng bộ ghi chú của bạn.'
    : 'Đăng nhập để tiếp tục đồng bộ ghi chú của bạn.';
  if (focus) $('account-email').focus();
}

function renderAccount(account = {}) {
  accountState = account;
  const hasUser = Boolean(account.user);
  $('account-local').hidden = hasUser;
  $('account-auth-view').hidden = hasUser && !reauthenticating;
  $('account-connected').hidden = !hasUser || reauthenticating;
  $('cancel-reauthenticate').hidden = !reauthenticating;
  const guestCount = Number(account.guestNoteCount) || 0;
  $('import-choice').hidden = guestCount === 0;
  $('import-choice-label').textContent = `Chuyển ${guestCount} ghi chú trên máy vào tài khoản này`;
  $('import-existing').hidden = !hasUser || guestCount === 0;
  $('import-existing-label').textContent = `Còn ${guestCount} ghi chú dùng khi chưa đăng nhập trên máy này.`;
  if (hasUser) {
    $('account-user-email').textContent = account.user.email;
    const status = account.syncStatus || 'pending';
    $('sync-state-label').textContent = status === 'idle' && !account.lastSyncedAt ? 'Sẵn sàng đồng bộ' : syncLabels[status] || 'Đang chờ đồng bộ';
    $('sync-state-label').dataset.state = status;
    const pending = Number(account.pendingCount) || 0;
    $('sync-detail').textContent = account.error || (pending
      ? `${pending} thay đổi đang được giữ trên máy để đồng bộ.`
      : account.lastSyncedAt ? 'Các thay đổi đã được lưu vào tài khoản.' : 'Ghi chú mới sẽ được lưu trên máy trước rồi đồng bộ vào tài khoản.');
    const date = new Date(account.lastSyncedAt);
    const validDate = Boolean(account.lastSyncedAt) && !Number.isNaN(date.getTime());
    $('sync-last-time').hidden = !validDate;
    $('sync-last-time').textContent = validDate ? 'Lần gần nhất: ' + new Intl.DateTimeFormat('vi-VN', { dateStyle: 'short', timeStyle: 'short' }).format(date) : '';
    $('reauthenticate').hidden = Boolean(account.authenticated) && !account.requiresLogin;
    $('account-logout').textContent = 'Đăng xuất';
    if (reauthenticating && !$('account-email').value) $('account-email').value = account.user.email;
  }
  if (account.configured === false) showAccountStatus('Đồng bộ chưa được bật cho bản này. Bạn vẫn có thể lưu và đọc ghi chú trên máy.', 'info');
  setAccountBusy(accountBusy);
}

async function refreshAccount() {
  const version = ++accountRefreshVersion;
  const { account, settings } = await request({ type: 'GET_STATE' });
  if (version === accountRefreshVersion) {
    reconcileConnectionScope(settings, account);
    renderAccount(account);
  }
  return account;
}

$('auth-login-tab').addEventListener('click', () => setAuthMode('login', true));
$('auth-register-tab').addEventListener('click', () => setAuthMode('register', true));
for (const id of ['auth-login-tab', 'auth-register-tab']) {
  $(id).addEventListener('keydown', event => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const mode = event.key === 'Home' ? 'login' : event.key === 'End' ? 'register' : authMode === 'login' ? 'register' : 'login';
    setAuthMode(mode);
    $(mode === 'login' ? 'auth-login-tab' : 'auth-register-tab').focus();
  });
}
$('reauthenticate').addEventListener('click', () => {
  reauthenticating = true;
  setAuthMode('login');
  $('account-email').value = accountState?.user?.email || '';
  renderAccount(accountState);
  $('account-password').focus();
});
$('cancel-reauthenticate').addEventListener('click', () => {
  reauthenticating = false;
  $('account-password').value = '';
  renderAccount(accountState);
});
$('account-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (!loaded || accountBusy) return;
  try {
    const email = $('account-email').value.trim();
    const password = $('account-password').value;
    // Must run inside this submit gesture, before awaiting any operation.
    const permission = chrome.permissions.request({ origins: [getAccountPermissionOrigin()] });
    setAccountBusy(true);
    showAccountStatus(authMode === 'register' ? 'Đang tạo tài khoản…' : 'Đang đăng nhập…', 'info');
    if (!await permission) throw new Error('Chưa được cấp quyền kết nối tài khoản. Bạn vẫn có thể dùng MindNote trên máy.');
    await request({ type: authMode === 'register' ? 'ACCOUNT_REGISTER' : 'ACCOUNT_LOGIN', email, password, importGuestNotes: $('import-guest-notes').checked });
    $('account-password').value = '';
    $('import-guest-notes').checked = false;
    reauthenticating = false;
    await refreshAccount();
    showAccountStatus(authMode === 'register'
      ? 'Đã tạo tài khoản. Ghi chú mới sẽ được lưu trên máy và đồng bộ khi có kết nối.'
      : 'Đã đăng nhập. Ghi chú mới sẽ được lưu trên máy và đồng bộ khi có kết nối.');
  } catch (error) { showAccountStatus(error.message, 'error'); }
  finally { setAccountBusy(false); }
});
$('sync-now').addEventListener('click', async () => {
  if (!loaded || accountBusy) return;
  setAccountBusy(true);
  showAccountStatus('Đang đồng bộ ghi chú…', 'info');
  try {
    await request({ type: 'ACCOUNT_SYNC' });
    const account = await refreshAccount();
    if (account?.syncStatus === 'error' || account?.syncStatus === 'auth_required') throw new Error(account.error || 'Chưa thể đồng bộ. Ghi chú trên máy vẫn được giữ.');
    showAccountStatus(account?.syncStatus === 'idle' && !account.pendingCount
      ? 'Đã đồng bộ ghi chú với tài khoản.'
      : 'Đã yêu cầu đồng bộ. Các thay đổi đang chờ vẫn được giữ trên máy.', account?.syncStatus === 'idle' ? 'success' : 'info');
  } catch (error) { showAccountStatus(error.message, 'error'); }
  finally { setAccountBusy(false); }
});
$('account-logout').addEventListener('click', async () => {
  if (!loaded || accountBusy) return;
  setAccountBusy(true);
  try {
    await request({ type: 'ACCOUNT_LOGOUT' });
    $('account-password').value = '';
    $('account-email').value = '';
    $('import-guest-notes').checked = false;
    reauthenticating = false;
    await refreshAccount();
    showAccountStatus('Đã đăng xuất. Bạn đang dùng thư viện trên máy; bản lưu riêng của tài khoản sẽ có khi đăng nhập lại.');
  } catch (error) { showAccountStatus(error.message, 'error'); }
  finally { setAccountBusy(false); }
});
$('import-existing-button').addEventListener('click', async () => {
  if (!loaded || accountBusy) return;
  setAccountBusy(true);
  try {
    await request({ type: 'ACCOUNT_IMPORT_GUEST', expectedAccountId: accountState?.user?.id || null });
    await refreshAccount();
    showAccountStatus('Đã chuyển ghi chú trên máy vào tài khoản và đưa vào hàng chờ đồng bộ.');
  } catch (error) { showAccountStatus(error.message, 'error'); }
  finally { setAccountBusy(false); }
});

async function request(message) {
  const result = await chrome.runtime.sendMessage(message);
  if (!result?.ok) throw new Error(result?.error || 'Chưa thể hoàn tất. Bạn thử lại nhé.');
  return result;
}

function showStatus(message, kind = 'success') {
  const status = $('settings-status');
  status.textContent = message;
  status.dataset.kind = kind;
  status.hidden = false;
}

function setBusy(value) {
  busy = value;
  $('settings-fields').disabled = busy || !loaded || settingsScopeChanged;
}

function updateTelegramVisibility() {
  const enabled = $('telegram-enabled').checked;
  $('telegram-fields').hidden = !enabled;
  $('bot-token').required = enabled;
  $('chat-id').required = enabled;
  if (!enabled && $('default-destination').value === 'telegram') $('default-destination').value = 'local';
}

function readSettings() {
  const enabled = $('telegram-enabled').checked;
  const botToken = enabled ? $('bot-token').value.trim() : '';
  const chatId = enabled ? $('chat-id').value.trim() : '';
  if (enabled && (!botToken || !chatId)) throw new Error('Bạn điền cả bot token và Chat ID để kết nối Telegram nhé.');
  if (enabled && /\s/.test(botToken)) throw new Error('Bot token không chứa khoảng trắng. Bạn kiểm tra lại token nhé.');
  return {
    defaultDestination: $('default-destination').value === 'telegram' ? 'telegram' : 'local',
    telegram: { botToken, chatId },
  };
}

function settingsFromFormOrShowError() {
  try {
    return readSettings();
  } catch (error) {
    showStatus(error.message, 'error');
    return null;
  }
}

function showDiscoveryStatus(message, kind = 'info') {
  $('chat-discovery').hidden = false;
  $('discovery-status').textContent = message;
  $('discovery-status').dataset.kind = kind;
}

function updateChatSelection() {
  const selected = $('chat-id').value.trim();
  for (const button of $('discovered-chats').querySelectorAll('button')) {
    button.setAttribute('aria-pressed', String(button.dataset.chatId === selected));
  }
}

function renderDiscoveredChats(chats) {
  const container = $('discovered-chats');
  container.replaceChildren();
  if (!chats.length) {
    showDiscoveryStatus('Chưa thấy cuộc trò chuyện nào. Mở bot, nhấn Start hoặc gửi một tin nhắn mới, rồi bấm tìm lại.');
    return;
  }
  showDiscoveryStatus(`Tìm thấy ${chats.length} cuộc trò chuyện. Chọn nơi bạn muốn nhận ghi chú.`);
  const types = { private: 'Cá nhân', group: 'Nhóm', supergroup: 'Nhóm', channel: 'Kênh' };
  for (const chat of chats) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'discovered-chat';
    button.dataset.chatId = String(chat.id);
    const title = document.createElement('span');
    title.className = 'discovered-chat-title';
    title.textContent = chat.title || 'Cuộc trò chuyện Telegram';
    const detail = document.createElement('span');
    detail.className = 'discovered-chat-detail';
    detail.textContent = `${types[chat.type] || 'Cuộc trò chuyện'} · Chat ID: ${chat.id}`;
    button.append(title, detail);
    button.addEventListener('click', () => {
      $('chat-id').value = String(chat.id);
      trackSettingsEdits();
      updateChatSelection();
      showDiscoveryStatus(`Đã chọn “${chat.title || chat.id}”. Gửi tin nhắn thử để kiểm tra nơi nhận.`);
    });
    container.append(button);
  }
  updateChatSelection();
}

$('telegram-enabled').addEventListener('change', updateTelegramVisibility);
$('default-destination').addEventListener('change', () => {
  if ($('default-destination').value === 'telegram') $('telegram-enabled').checked = true;
  updateTelegramVisibility();
});
$('toggle-token').addEventListener('click', () => {
  const show = $('bot-token').type === 'password';
  $('bot-token').type = show ? 'text' : 'password';
  $('toggle-token').textContent = show ? 'Ẩn' : 'Hiện';
  $('toggle-token').setAttribute('aria-label', show ? 'Ẩn bot token' : 'Hiện bot token');
  $('toggle-token').setAttribute('aria-pressed', String(show));
});
$('chat-id').addEventListener('input', updateChatSelection);
$('bot-token').addEventListener('input', () => {
  // Results belong to this bot only; never reuse them after its token changes.
  $('discovered-chats').replaceChildren();
  $('chat-discovery').hidden = true;
});
$('discover-chats').addEventListener('click', async () => {
  if (!loaded || busy) return;
  const botToken = $('bot-token').value.trim();
  if (!botToken || /\s/.test(botToken)) {
    showDiscoveryStatus('Bạn nhập bot token hợp lệ trước khi tìm cuộc trò chuyện nhé.', 'error');
    $('bot-token').focus();
    return;
  }

  try {
    // This is a deliberate read of recent bot updates, with no webhook changes.
    const permission = chrome.permissions.request({ origins: [TELEGRAM_ORIGIN] });
    setBusy(true);
    $('discovered-chats').replaceChildren();
    showDiscoveryStatus('Đang tìm các cuộc trò chuyện gần đây của bot…');
    if (!(await permission)) throw new Error('Chưa được cấp quyền kết nối Telegram. Chưa tìm cuộc trò chuyện.');
    const { chats } = await request({ type: 'GET_TELEGRAM_CHATS', telegram: { botToken } });
    renderDiscoveredChats(chats || []);
  } catch (error) {
    const message = /webhook/i.test(error.message)
      ? `${error.message} Bạn có thể dùng một bot mới dành riêng cho MindNote, hoặc nhập Chat ID thủ công. MindNote không thay đổi webhook.`
      : error.message;
    showDiscoveryStatus(message, 'error');
  } finally {
    setBusy(false);
  }
});

$('settings-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!loaded || busy || settingsScopeChanged) return;
  const settings = settingsFromFormOrShowError();
  if (!settings) return;
  const expectedAccountId = settingsAccountId;

  // Request permission in this user gesture, before awaiting any other work.
  const permission = settings.telegram.botToken
    ? chrome.permissions.request({ origins: [TELEGRAM_ORIGIN] })
    : Promise.resolve(true);
  setBusy(true);
  showStatus('Đang lưu cài đặt…', 'info');
  try {
    if (!(await permission)) throw new Error('Chưa được cấp quyền kết nối Telegram. Cài đặt trước đó vẫn được giữ.');
    const result = await request({ type: 'SAVE_SETTINGS', settings, expectedAccountId });
    // A response from the previous account must not reset the new view's guard.
    if (settingsScopeChanged || (accountState?.user?.id || null) !== expectedAccountId) return;
    loadConnectionSettings(result.settings || settings, expectedAccountId);
    showStatus('Đã lưu cài đặt. Các ghi chú tiếp theo sẽ dùng nơi nhận bạn vừa chọn.');
  } catch (error) {
    showStatus(error.message, 'error');
  } finally {
    setBusy(false);
  }
});

$('test-telegram').addEventListener('click', async () => {
  if (!loaded || busy) return;
  const settings = settingsFromFormOrShowError();
  if (!settings) return;
  if (!settings.telegram.botToken || !settings.telegram.chatId) {
    showStatus('Bạn bật kết nối và nhập thông tin Telegram trước nhé.', 'error');
    return;
  }

  // Sending a test is explicit; merely opening this page never contacts Telegram.
  const permission = chrome.permissions.request({ origins: [TELEGRAM_ORIGIN] });
  setBusy(true);
  showStatus('Đang gửi tin nhắn thử đến Telegram…', 'info');
  try {
    if (!(await permission)) throw new Error('Chưa được cấp quyền kết nối Telegram. Chưa gửi tin nhắn thử.');
    await request({ type: 'TEST_TELEGRAM', telegram: settings.telegram });
    showStatus('Đã gửi tin nhắn thử. Kiểm tra Telegram, rồi bấm “Lưu cài đặt” để ghi nhớ kết nối.');
  } catch (error) {
    showStatus(error.message, 'error');
  } finally {
    setBusy(false);
  }
});

async function load() {
  try {
    const { settings, account } = await request({ type: 'GET_STATE' });
    loaded = true;
    loadConnectionSettings(settings, account?.user?.id || null);
    renderAccount(account);
    setBusy(false);
    $('account-status').hidden = account?.configured !== false;
    $('settings-status').hidden = true;
  } catch (error) {
    showStatus(`${error.message} Cài đặt chưa được mở để tránh ghi đè dữ liệu. Hãy tải lại trang.`, 'error');
    showAccountStatus('Chưa mở được trạng thái tài khoản. Hãy tải lại trang; ghi chú đã lưu vẫn được giữ.', 'error');
  }
}

chrome.storage.onChanged.addListener((_changes, area) => {
  if (area !== 'local' || !loaded) return;
  // Account switches refresh clean scoped settings; edited forms are frozen
  // until reload so credentials can never be saved into a different account.
  void refreshAccount().catch(error => showAccountStatus(error.message, 'error'));
});
$('settings-form').addEventListener('input', trackSettingsEdits);
$('settings-form').addEventListener('change', trackSettingsEdits);
$('reload-connections').addEventListener('click', () => location.reload());
load();
