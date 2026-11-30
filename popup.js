const $ = (id) => document.getElementById(id);
let loaded = false;
let busy = false;
let syncBusy = false;
let refreshVersion = 0;
let currentAccountId = null;
let pageAccess = null;
let pageToolsBusy = false;

async function request(message) {
  const result = await chrome.runtime.sendMessage(message);
  if (!result?.ok) throw new Error(result?.error || 'Chưa thể hoàn tất. Bạn thử lại nhé.');
  return result;
}

function showStatus(message, kind = 'success') {
  const status = $('popup-status');
  status.textContent = message;
  status.dataset.kind = kind;
  status.hidden = false;
}

function setBusy(value) {
  busy = value;
  $('save-selection').disabled = busy || !loaded;
  $('save-quick-note').disabled = busy || !loaded;
  $('quick-note-text').disabled = busy || !loaded;
}

function renderPageAccess() {
  const supported = Boolean(pageAccess?.supported);
  $('open-page-sidebar').disabled = pageToolsBusy || !supported;
  $('open-page-sidebar').textContent = pageAccess?.enabled ? 'Mở ghi chú trên trang' : 'Mở và giữ sidebar trên website này';
  $('toggle-page-tools').disabled = pageToolsBusy || !supported;
  $('toggle-page-tools').setAttribute('aria-pressed', String(Boolean(pageAccess?.enabled)));
  $('toggle-page-tools').textContent = pageAccess?.enabled ? 'Tắt nút lưu trên website này' : 'Bật nút lưu trên website này';
  $('page-tools-hint').textContent = supported
    ? pageAccess.enabled
      ? `Nút Lưu xuất hiện khi bôi đen trên ${pageAccess.hostname}. Bạn có thể tắt bất cứ lúc nào.`
      : `Chỉ bật cho ${pageAccess.hostname}. Chưa bật vẫn có thể dùng chuột phải để lưu.`
    : 'Trang này không cho phép hiện nút lưu hoặc sidebar. Bạn có thể dán nội dung vào ghi chú nhanh.';
}

async function refreshPageAccess() {
  try {
    const result = await request({ type: 'GET_PAGE_ACCESS' });
    pageAccess = result.pageAccess || null;
    renderPageAccess();
  } catch {
    pageAccess = null;
    renderPageAccess();
    $('page-tools-hint').textContent = 'Chưa kiểm tra được trang đang mở. Hãy đóng rồi mở lại tiện ích; chức năng lưu ghi chú vẫn dùng được.';
  }
}

function openLibrary(noteId = '') {
  const hash = noteId ? `#${encodeURIComponent(noteId)}` : '';
  return chrome.tabs.create({ url: chrome.runtime.getURL(`library.html${hash}`) });
}

function openAccount() {
  return chrome.tabs.create({ url: chrome.runtime.getURL('options.html#account') });
}

function renderAccount(account = {}) {
  const hasAccount = Boolean(account.user);
  const needsLogin = hasAccount && (!account.authenticated || account.requiresLogin || account.syncStatus === 'auth_required');
  $('popup-account-identity').textContent = hasAccount ? account.user.email : 'Không cần tài khoản để bắt đầu';
  let label = 'Đang dùng trên máy này';
  if (hasAccount) {
    if (needsLogin) label = 'Đăng nhập lại để tiếp tục đồng bộ';
    else if (account.syncStatus === 'syncing') label = 'Đang đồng bộ…';
    else if (account.syncStatus === 'error') label = 'Chưa đồng bộ được. Bản trên máy vẫn được giữ.';
    else if (account.pendingCount > 0 || account.syncStatus === 'pending') label = `${account.pendingCount || 'Có'} thay đổi chờ đồng bộ`;
    else if (account.lastSyncedAt) label = 'Đã đồng bộ';
    else label = 'Sẵn sàng đồng bộ';
  }
  $('popup-account-status').textContent = label;
  $('popup-account-status').title = account.error || '';
  $('popup-account-status').dataset.kind = needsLogin || account.syncStatus === 'error' ? 'error' : 'normal';
  $('popup-account-link').textContent = needsLogin ? 'Đăng nhập lại' : hasAccount ? 'Tài khoản' : 'Đăng nhập để đồng bộ';
  $('popup-sync-now').hidden = !account.authenticated || needsLogin;
  $('popup-sync-now').disabled = syncBusy || account.syncStatus === 'syncing';
}

function makeElement(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

function sourceLabel(note) {
  try {
    const url = new URL(note.url);
    if (url.protocol === 'https:' || url.protocol === 'http:') return url.hostname.replace(/^www\./, '');
  } catch { /* Notes typed by hand have no source URL. */ }
  return note.title || 'Ghi chú nhanh';
}

function renderNote(note) {
  const button = makeElement('button', 'recent-note');
  button.type = 'button';
  button.title = 'Mở trong thư viện';
  button.append(makeElement('p', 'recent-note-text', note.text));
  const meta = makeElement('span', 'recent-note-meta');
  meta.append(makeElement('span', 'recent-note-source', sourceLabel(note)));
  const date = new Date(note.createdAt);
  if (!Number.isNaN(date.getTime())) {
    meta.append(makeElement('span', 'recent-note-dot', '·'));
    meta.append(makeElement('time', '', new Intl.DateTimeFormat('vi-VN', { day: '2-digit', month: '2-digit' }).format(date)));
  }
  const delivery = note.delivery?.telegram?.status;
  const labels = { pending: 'Đợi gửi', sending: 'Đang gửi', sent: 'Đã gửi Telegram', failed: 'Gửi lỗi' };
  if (labels[delivery]) meta.append(makeElement('span', 'recent-note-delivery', labels[delivery]));
  button.append(meta);
  button.addEventListener('click', () => openLibrary(note.id).catch((error) => showStatus(error.message, 'error')));
  return button;
}

async function refresh() {
  const version = ++refreshVersion;
  try {
    const { notes, settings, account } = await request({ type: 'GET_STATE' });
    if (version !== refreshVersion) return;
    currentAccountId = account?.user?.id || null;
    const sortedNotes = [...notes].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
    const container = $('recent-notes');
    container.replaceChildren();
    if (sortedNotes.length) {
      for (const note of sortedNotes.slice(0, 3)) container.append(renderNote(note));
    } else {
      container.append(makeElement('p', 'empty-copy', 'Sổ tay đang chờ ý tưởng đầu tiên. Chọn một đoạn văn trên web rồi lưu thử nhé.'));
    }
    $('note-count').textContent = `${notes.length} ghi chú`;
    const unread = notes.filter((note) => !note.reviewed).length;
    $('unreviewed-count').textContent = unread ? `${unread} ghi chú chờ bạn đọc lại` : 'Một chút mỗi ngày, nhớ được nhiều hơn.';
    $('destination').textContent = settings.defaultDestination === 'telegram' ? 'Lưu trên máy và gửi đến Telegram' : account?.user ? 'Lưu trên máy trước, đồng bộ theo tài khoản' : 'Lưu riêng trên trình duyệt này';
    renderAccount(account);
    loaded = true;
    setBusy(busy);
  } catch (error) {
    if (version !== refreshVersion) return;
    showStatus(error.message, 'error');
    if (!loaded) $('recent-notes').replaceChildren(makeElement('p', 'empty-copy', 'Chưa thể mở ghi chú. Hãy thử đóng rồi mở lại tiện ích.'));
  }
}

async function save(message) {
  if (!loaded || busy) return;
  const expectedAccountId = currentAccountId;
  setBusy(true);
  try {
    const { note } = await request({ ...message, expectedAccountId });
    const delivery = note?.delivery?.telegram?.status;
    const queued = delivery === 'pending' || delivery === 'sending';
    showStatus(queued ? 'Đã lưu trên máy. Ghi chú đang chờ gửi Telegram.' : 'Đã lưu vào MindNote. Bạn có thể đọc lại trong thư viện.');
    if (message.type === 'SAVE_NOTE') {
      $('quick-note-form').reset();
      $('quick-note').open = false;
    }
    await refresh();
  } catch (error) {
    showStatus(error.message, 'error');
  } finally {
    setBusy(false);
  }
}

$('save-selection').addEventListener('click', () => save({ type: 'SAVE_SELECTION' }));
$('quick-note-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const text = $('quick-note-text').value.trim();
  if (!text) {
    showStatus('Bạn nhập nội dung ghi chú trước nhé.', 'error');
    $('quick-note-text').focus();
    return;
  }
  save({ type: 'SAVE_NOTE', text, title: 'Ghi chú nhanh', url: '', tags: [], comment: '' });
});
$('open-library').addEventListener('click', () => openLibrary().catch((error) => showStatus(error.message, 'error')));
$('open-page-sidebar').addEventListener('click', async () => {
  if (pageToolsBusy || !pageAccess?.supported) return;
  const selectedPage = { ...pageAccess };
  // Persistent website access must be requested in this click gesture, not
  // later in the service worker after the user gesture has been consumed.
  try {
    const permission = selectedPage.enabled ? Promise.resolve(true) : chrome.permissions.request({ origins: [selectedPage.origin] });
    pageToolsBusy = true;
    renderPageAccess();
    const granted = await permission;
    const result = await request({ type: 'OPEN_PAGE_SIDEBAR', expectedAccountId: currentAccountId });
    if (granted && result.persistent) window.close();
    else {
      await refreshPageAccess();
      showStatus('Sidebar đang mở tạm trên tab này. Cho phép MindNote trên website để giữ công cụ sau khi tải lại trang.');
    }
  } catch (error) {
    showStatus(error.message, 'error');
  } finally { pageToolsBusy = false; renderPageAccess(); }
});
$('toggle-page-tools').addEventListener('click', async () => {
  if (pageToolsBusy || !pageAccess?.supported) return;
  const selectedPage = { ...pageAccess };
  const enabled = !selectedPage.enabled;
  try {
    // Keep the permission request in this click gesture, before the first await.
    const permission = enabled ? chrome.permissions.request({ origins: [selectedPage.origin] }) : Promise.resolve(true);
    pageToolsBusy = true;
    renderPageAccess();
    if (!await permission) throw new Error('Chưa bật nút lưu vì bạn chưa cho phép truy cập website này. Bạn vẫn có thể lưu bằng chuột phải.');
    await request({ type: 'SET_PAGE_TOOLS', tabId: selectedPage.tabId, enabled });
    await refreshPageAccess();
    showStatus(enabled ? `Đã bật nút lưu trên ${selectedPage.hostname}. Bôi đen một đoạn để thử.` : `Đã tắt nút lưu trên ${selectedPage.hostname}.`);
  } catch (error) { showStatus(error.message, 'error'); await refreshPageAccess(); }
  finally { pageToolsBusy = false; renderPageAccess(); }
});
$('open-settings').addEventListener('click', () => chrome.runtime.openOptionsPage().catch((error) => showStatus(error.message, 'error')));
$('popup-account-link').addEventListener('click', () => openAccount().catch(error => showStatus(error.message, 'error')));
$('popup-sync-now').addEventListener('click', async () => {
  if (syncBusy) return;
  syncBusy = true;
  $('popup-sync-now').disabled = true;
  try {
    const { account } = await request({ type: 'ACCOUNT_SYNC' });
    if (account?.syncStatus === 'error' || account?.requiresLogin) throw new Error(account.error || 'Chưa thể đồng bộ. Ghi chú trên máy vẫn được giữ.');
    if (account?.lastSyncedAt && !account.pendingCount && account.syncStatus === 'idle') showStatus('Ghi chú đã được đồng bộ.');
    await refresh();
  } catch (error) { showStatus(error.message, 'error'); }
  finally { syncBusy = false; await refresh(); }
});
chrome.storage.onChanged.addListener((_changes, areaName) => {
  if (areaName === 'local') refresh();
});
refresh();
refreshPageAccess();
