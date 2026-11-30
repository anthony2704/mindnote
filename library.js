import { renderRichContent, richContentToMarkdown } from './lib/rich-content.js';

const $ = (selector) => document.querySelector(selector);
const ui = {
  grid: $('#notes-grid'),
  search: $('#search'),
  sort: $('#sort'),
  editDialog: $('#edit-dialog'),
  deleteDialog: $('#delete-dialog'),
  importDialog: $('#import-dialog'),
  toast: $('#toast'),
};
const state = { notes: [], settings: {}, account: {}, filter: 'all', tag: '', query: '', sort: 'newest', loaded: false };
let refreshVersion = 0;
let toastTimer;
let editId = null;
let deleteId = null;
let editScope = null;
let deleteScope = null;
let importScope = null;
let pendingImportNotes = null;
let syncBusy = false;
let pendingHash = readHash();
const dateFormat = new Intl.DateTimeFormat('vi-VN', { day: '2-digit', month: '2-digit', year: 'numeric' });
const fullDateFormat = new Intl.DateTimeFormat('vi-VN', { dateStyle: 'full', timeStyle: 'short' });

function make(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function normalize(text) {
  return String(text || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toLocaleLowerCase('vi');
}

function notify(message, error = false) {
  clearTimeout(toastTimer);
  ui.toast.textContent = message;
  ui.toast.classList.toggle('is-error', error);
  ui.toast.hidden = false;
  toastTimer = setTimeout(() => { ui.toast.hidden = true; }, error ? 8000 : 4000);
}

async function request(type, payload = {}) {
  const result = await chrome.runtime.sendMessage({ type, ...payload });
  if (!result?.ok) throw new Error(result?.error || 'Chưa thực hiện được thao tác. Vui lòng thử lại.');
  return result;
}

function safeSource(value) {
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' || url.protocol === 'http:') return url;
  } catch { /* A missing or unsupported source is rendered as plain text. */ }
  return null;
}

function telegramReady() {
  return Boolean(state.settings.telegram?.botToken && state.settings.telegram?.chatId);
}

function accountScope(account = state.account) {
  return account?.user?.id || null;
}

function openAccount() {
  return chrome.tabs.create({ url: chrome.runtime.getURL('options.html#account') });
}

function renderAccount() {
  const account = state.account;
  const hasAccount = Boolean(account.user);
  const needsLogin = hasAccount && (!account.authenticated || account.requiresLogin || account.syncStatus === 'auth_required');
  $('#account-identity').textContent = hasAccount ? account.user.email : 'Ghi chú của bạn, ngay tại đây.';
  let status = 'Đang dùng trên máy này. Đăng nhập khi bạn muốn sao lưu và đồng bộ.';
  if (hasAccount) {
    if (needsLogin) status = 'Đăng nhập lại để tiếp tục đồng bộ. Các ghi chú trên máy vẫn được giữ.';
    else if (account.syncStatus === 'syncing') status = 'Đang đồng bộ những điều bạn đã lưu…';
    else if (account.syncStatus === 'error') status = 'Chưa đồng bộ được. Bạn vẫn có thể lưu và đọc ghi chú trên máy.';
    else if (account.pendingCount > 0 || account.syncStatus === 'pending') status = `${account.pendingCount || 'Có'} thay đổi trên máy đang chờ đồng bộ.`;
    else if (account.lastSyncedAt) {
      const date = parsedDate(account.lastSyncedAt);
      status = date ? 'Đã đồng bộ · ' + fullDateFormat.format(date) : 'Đã đồng bộ';
    } else status = 'Sẵn sàng đồng bộ. Bản trên máy được giữ khi chưa có kết nối.';
  }
  $('#account-status').textContent = status;
  $('#account-error').textContent = hasAccount ? account.error || '' : '';
  $('#account-error').hidden = !hasAccount || !account.error;
  $('.account-strip').dataset.kind = needsLogin || account.syncStatus === 'error' ? 'error' : 'normal';
  $('#account-link').textContent = needsLogin ? 'Đăng nhập lại' : hasAccount ? 'Tài khoản' : 'Đăng nhập để đồng bộ';
  $('#sync-now').hidden = !account.authenticated || needsLogin;
  $('#sync-now').disabled = syncBusy || account.syncStatus === 'syncing';
  $('#local-storage-copy').textContent = hasAccount ? 'Ghi chú đang mở thuộc tài khoản này. Một bản trên máy luôn được giữ để đọc khi mất mạng.' : 'Lưu ngay trên máy. Đăng nhập khi bạn muốn sao lưu và đồng bộ.';
}

// Backups intentionally contain note content only, never account, delivery or
// local synchronization metadata. The same whitelist is used for imports.
function publicNote(note) {
  const fields = ['id', 'text', 'title', 'url', 'createdAt', 'updatedAt', 'tags', 'comment', 'reviewed', 'content', 'anchor'];
  return Object.fromEntries(fields.filter(field => Object.hasOwn(note, field)).map(field => [field, note[field]]));
}

async function assertScope(expected) {
  const current = await request('GET_STATE');
  if (accountScope(current.account) !== expected) {
    throw new Error('Tài khoản đang mở đã thay đổi. Hãy mở lại thao tác trong thư viện hiện tại.');
  }
}

function readHash() {
  try { return decodeURIComponent(location.hash.slice(1)); }
  catch { return ''; }
}

function focusLinkedNote() {
  if (!pendingHash) return;
  const card = [...ui.grid.children].find((node) => node.dataset.noteId === pendingHash);
  pendingHash = '';
  if (!card) return;
  card.classList.add('is-target');
  card.tabIndex = -1;
  card.focus({ preventScroll: true });
  card.scrollIntoView({ block: 'center', behavior: 'instant' });
}

function parsedDate(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function actionButton(label, title, handler, className = '') {
  const button = make('button', 'card-action ' + className, label);
  button.type = 'button';
  button.title = title;
  button.addEventListener('click', async () => {
    button.disabled = true;
    try {
      await handler(button);
    } catch (error) {
      notify(error.message || 'Có lỗi xảy ra. Vui lòng thử lại.', true);
    } finally {
      button.disabled = false;
    }
  });
  return button;
}

async function openNoteSource(note, expectedAccountId) {
  await assertScope(expectedAccountId);
  const result = await request('OPEN_NOTE_SOURCE', { id: note.id, expectedAccountId });
  if (result.status === 'ambiguous') notify('Đã mở nguồn. Có nhiều đoạn giống nhau nên chưa xác định được vị trí chính xác.');
  else if (result.status === 'not_found') notify('Đã mở nguồn. Nội dung có thể đã thay đổi nên chưa tìm lại được đoạn đã lưu.');
  else if (result.mode === 'text_fragment') notify('Đã mở nguồn để trình duyệt tìm đoạn đã lưu.');
  else if (result.mode === 'source') notify('Đã mở trang nguồn.');
}

function renderNote(note) {
  const noteScope = accountScope();
  const article = make('article', 'note-card');
  article.dataset.noteId = note.id;
  article.setAttribute('aria-label', note.title || 'Ghi chú đã lưu');
  const source = safeSource(note.url);
  const sourceHeader = make('div', 'note-source');
  const sourceIcon = make('span', 'source-icon', source ? source.hostname.replace(/^www\./, '').slice(0, 1).toUpperCase() : 'M');
  sourceIcon.setAttribute('aria-hidden', 'true');
  const sourceDetails = make('div', 'source-details');
  const sourceTitle = make(source ? 'a' : 'span', 'source-title', note.title || source?.hostname || 'Ghi chú đã lưu');
  if (source) {
    sourceTitle.href = source.href;
    sourceTitle.target = '_blank';
    sourceTitle.rel = 'noopener noreferrer';
    sourceTitle.title = 'Mở nguồn: ' + source.href;
    if (note.anchor) {
      sourceTitle.title = 'Mở đúng đoạn đã lưu: ' + source.href;
      sourceTitle.addEventListener('click', event => {
        if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        void openNoteSource(note, noteScope).catch(error => notify(error.message, true));
      });
    }
  }
  sourceDetails.append(sourceTitle, make('span', 'source-domain', source ? source.hostname.replace(/^www\./, '') : 'Nguồn không có đường dẫn web'));
  sourceHeader.append(sourceIcon, sourceDetails);
  if (note.reviewed) sourceHeader.append(make('span', 'review-dot', 'Đã đọc lại'));
  article.append(sourceHeader);
  const text = make(note.content ? 'div' : 'blockquote', 'note-quote' + (note.content ? ' has-rich-content' : ''));
  if (note.content) renderRichContent(text, note.content, note.text || '');
  else text.textContent = note.text || '';
  const shouldCollapse = (note.text || '').length > 650 || (note.text || '').split('\n').length > 7;
  if (shouldCollapse) text.classList.add('is-collapsed');
  article.append(text);
  if (shouldCollapse) {
    const expand = make('button', 'expand-note', 'Đọc đầy đủ ↓');
    expand.type = 'button';
    expand.setAttribute('aria-expanded', 'false');
    expand.addEventListener('click', () => {
      const collapsed = text.classList.toggle('is-collapsed');
      expand.textContent = collapsed ? 'Đọc đầy đủ ↓' : 'Thu gọn ↑';
      expand.setAttribute('aria-expanded', String(!collapsed));
    });
    article.append(expand);
  }
  if (note.comment) article.append(make('p', 'note-comment', note.comment));
  if (note.tags?.length) {
    const tags = make('div', 'note-tags');
    for (const tag of note.tags) {
      const chip = make('button', 'note-tag', '# ' + tag);
      chip.type = 'button';
      chip.title = 'Lọc theo chủ đề ' + tag;
      chip.addEventListener('click', () => { state.tag = tag; render(); });
      tags.append(chip);
    }
    article.append(tags);
  }
  const delivery = note.delivery?.telegram;
  if (delivery && delivery.status !== 'not_requested') {
    const status = make('div', 'delivery-status');
    const statusLabels = {
      pending: 'Đang chờ gửi Telegram',
      sending: 'Đang gửi Telegram…',
      sent: 'Đã gửi Telegram',
      failed: 'Gửi Telegram chưa thành công',
    };
    status.classList.toggle('is-failed', delivery.status === 'failed');
    status.classList.toggle('is-sent', delivery.status === 'sent');
    status.append(make('span', '', (delivery.status === 'sent' ? '✓ ' : '◌ ') + (statusLabels[delivery.status] || 'Đã lưu trong trình duyệt')));
    if (delivery.error) status.title = delivery.error;
    if (delivery.status === 'failed' && telegramReady()) {
      const retry = actionButton('Thử lại', 'Thử gửi lại ghi chú sang Telegram', async () => {
        await request('SEND_TELEGRAM', { id: note.id, expectedAccountId: noteScope });
        notify('Đã đưa ghi chú vào hàng chờ Telegram.');
        await refresh();
      });
      retry.className = 'delivery-retry';
      status.append(retry);
    }
    article.append(status);
    if (delivery.status === 'failed' && delivery.error) {
      article.append(make('p', 'delivery-error', delivery.error));
    }
  }
  const footer = make('footer', 'note-card-footer');
  const date = parsedDate(note.createdAt);
  const time = make('time', '', date ? dateFormat.format(date) : 'Không rõ ngày lưu');
  if (date) {
    time.dateTime = date.toISOString();
    time.title = fullDateFormat.format(date);
  }
  footer.append(time);
  if (source && note.anchor) footer.append(actionButton('↗ Mở đúng đoạn', 'Mở nguồn và tìm lại đoạn đã lưu', () => openNoteSource(note, noteScope), 'open-source-action'));
  const actions = make('div', 'note-actions');
  const reviewedButton = actionButton(
    note.reviewed ? '✓ Đã đọc' : '✓ Đánh dấu đã đọc',
    note.reviewed ? 'Đưa về danh sách chưa đọc lại' : 'Đánh dấu đã đọc lại',
    async () => {
      await request('UPDATE_NOTE', { id: note.id, patch: { reviewed: !note.reviewed }, expectedAccountId: noteScope });
      await refresh();
    },
    note.reviewed ? 'is-reviewed' : '',
  );
  reviewedButton.setAttribute('aria-pressed', String(Boolean(note.reviewed)));
  actions.append(reviewedButton);
  const menu = make('details', 'note-menu');
  const summary = make('summary', '', '···');
  summary.setAttribute('aria-label', 'Thao tác với ghi chú');
  const menuContent = make('div', 'note-menu-content');
  menuContent.append(
    actionButton('Chỉnh sửa ghi chú', 'Thêm nhận xét và chủ đề', () => { menu.open = false; openEdit(note); }),
    actionButton('Sao chép nội dung', 'Sao chép đoạn trích và đường dẫn nguồn', async () => {
      await navigator.clipboard.writeText(richContentToMarkdown(note.content, note.text || '') + (source ? '\n\nNguồn: ' + source.href : ''));
      menu.open = false;
      notify('Đã sao chép ghi chú.');
    }),
  );
  if (telegramReady() && delivery?.status !== 'sent') {
    const sendButton = actionButton('Gửi sang Telegram', 'Gửi ghi chú này sang Telegram', async () => {
      await request('SEND_TELEGRAM', { id: note.id, expectedAccountId: noteScope });
      menu.open = false;
      notify('Đã đưa ghi chú vào hàng chờ Telegram.');
      await refresh();
    });
    sendButton.disabled = delivery?.status === 'pending' || delivery?.status === 'sending';
    menuContent.append(sendButton);
  }
  menuContent.append(actionButton('Xóa ghi chú', 'Xóa ghi chú khỏi trình duyệt', () => { menu.open = false; openDelete(note); }, 'delete-action'));
  menu.append(summary, menuContent);
  actions.append(menu);
  footer.append(actions);
  article.append(footer);
  return article;
}

function renderTags() {
  const counts = new Map();
  for (const note of state.notes) {
    for (const tag of note.tags || []) counts.set(tag, (counts.get(tag) || 0) + 1);
  }
  if (state.tag && !counts.has(state.tag)) state.tag = '';
  const tags = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'vi'));
  const list = $('#tag-list');
  list.replaceChildren();
  for (const [tag, count] of tags) {
    const button = make('button', 'tag-filter' + (state.tag === tag ? ' is-active' : ''));
    button.type = 'button';
    button.setAttribute('aria-pressed', String(state.tag === tag));
    button.append(make('span', '', '#'), make('span', '', tag), make('small', '', String(count)));
    button.addEventListener('click', () => { state.tag = state.tag === tag ? '' : tag; render(); });
    list.append(button);
  }
  $('#no-tags').hidden = tags.length > 0;
  $('#clear-tag').hidden = !state.tag;
}

function render() {
  renderAccount();
  renderTags();
  const reviewed = state.notes.filter((note) => note.reviewed).length;
  $('#count-all').textContent = state.notes.length;
  $('#count-unreviewed').textContent = state.notes.length - reviewed;
  $('#count-reviewed').textContent = reviewed;
  const filterTitles = { all: 'Tất cả ghi chú', unreviewed: 'Chưa đọc lại', reviewed: 'Đã đọc lại' };
  for (const button of document.querySelectorAll('[data-filter]')) {
    const active = button.dataset.filter === state.filter;
    button.classList.toggle('is-active', active);
    if (active) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  }
  const terms = normalize(state.query.trim()).split(/\s+/).filter(Boolean);
  const notes = state.notes.filter((note) => {
    if (state.filter === 'unreviewed' && note.reviewed) return false;
    if (state.filter === 'reviewed' && !note.reviewed) return false;
    if (state.tag && !(note.tags || []).includes(state.tag)) return false;
    const haystack = normalize([note.text, note.title, note.url, note.comment, ...(note.tags || [])].join(' '));
    return terms.every((term) => haystack.includes(term));
  }).sort((a, b) => {
    const result = (parsedDate(b.createdAt)?.getTime() || 0) - (parsedDate(a.createdAt)?.getTime() || 0);
    return state.sort === 'oldest' ? -result : result;
  });
  const title = $('#list-title');
  title.replaceChildren(document.createTextNode(state.tag ? '# ' + state.tag : filterTitles[state.filter]), make('span', '', String(notes.length)));
  $('#collection-summary').textContent = state.notes.length === 0
    ? 'Sẵn sàng cho điều đáng nhớ đầu tiên'
    : terms.length || state.tag || state.filter !== 'all'
      ? notes.length + ' / ' + state.notes.length + ' ghi chú'
      : (state.notes.length - reviewed) + ' ghi chú chưa đọc lại';
  ui.grid.replaceChildren(...notes.map(renderNote));
  focusLinkedNote();
  ui.grid.setAttribute('aria-busy', 'false');
  $('#empty-state').hidden = !state.loaded || state.notes.length > 0;
  $('#no-results').hidden = !state.loaded || state.notes.length === 0 || notes.length > 0;
  $('#export-markdown').disabled = state.notes.length === 0;
  $('#export-json').disabled = state.notes.length === 0;
}

async function refresh() {
  const version = ++refreshVersion;
  try {
    const result = await request('GET_STATE');
    if (version !== refreshVersion) return;
    const changedAccount = state.loaded && accountScope(result.account) !== accountScope();
    if (changedAccount) {
      state.filter = 'all'; state.tag = ''; state.query = ''; ui.search.value = '';
      for (const dialog of [ui.editDialog, ui.deleteDialog, ui.importDialog]) if (dialog.open) dialog.close();
    }
    state.notes = Array.isArray(result.notes) ? result.notes : [];
    state.settings = result.settings || {};
    state.account = result.account || {};
    state.loaded = true;
    $('#error-panel').hidden = true;
    render();
  } catch (error) {
    if (version !== refreshVersion) return;
    ui.grid.setAttribute('aria-busy', 'false');
    $('#load-error').textContent = error.message || 'Không mở được thư viện. Hãy thử tải lại.';
    $('#error-panel').hidden = false;
    $('#collection-summary').textContent = 'Chưa tải được thư viện';
  }
}

function openEdit(note) {
  editId = note.id;
  editScope = accountScope();
  $('#edit-preview').textContent = note.text;
  $('#edit-comment').value = note.comment || '';
  $('#edit-tags').value = (note.tags || []).join(', ');
  $('#edit-error').hidden = true;
  ui.editDialog.showModal();
  $('#edit-comment').focus();
}

function openDelete(note) {
  deleteId = note.id;
  deleteScope = accountScope();
  const description = accountScope()
    ? 'Ghi chú sẽ bị xóa khỏi trình duyệt này và khỏi tài khoản khi đồng bộ. Thao tác không thể hoàn tác.'
    : 'Ghi chú sẽ bị xóa khỏi trình duyệt này và không thể khôi phục.';
  $('#delete-description').textContent = description + (note.delivery?.telegram?.status === 'sent' ? ' Bản đã gửi sang Telegram vẫn còn ở đó.' : '');
  $('#delete-error').hidden = true;
  ui.deleteDialog.showModal();
  $('#cancel-delete').focus();
}

function exportFilename(extension) {
  const date = new Date();
  const stamp = [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-');
  return 'mindnote-' + stamp + '.' + extension;
}

function downloadFile(content, type, extension) {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const link = make('a');
  link.href = url;
  link.download = exportFilename(extension);
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
  $('#export-menu').open = false;
  notify('Đã xuất toàn bộ ' + state.notes.length + ' ghi chú.');
}

function exportMarkdown() {
  const lines = ['# Ghi chú MindNote', '', 'Xuất lúc: ' + new Date().toLocaleString('vi-VN'), '', 'Tổng cộng: ' + state.notes.length + ' ghi chú', ''];
  for (const note of [...state.notes].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))) {
    lines.push('---', '', '## ' + (note.title || 'Ghi chú').replace(/[\r\n]+/g, ' '), '');
    const date = parsedDate(note.createdAt);
    if (date) lines.push('Ngày lưu: ' + fullDateFormat.format(date));
    const source = safeSource(note.url);
    if (source) lines.push('Nguồn: ' + source.href);
    lines.push('Trạng thái: ' + (note.reviewed ? 'Đã đọc lại' : 'Chưa đọc lại'));
    if (note.tags?.length) lines.push('Chủ đề: ' + note.tags.join(', '));
    const body = richContentToMarkdown(note.content, note.text || '');
    lines.push('', ...(note.content ? [body] : body.split(/\r?\n/).map((line) => '> ' + line)), '');
    if (note.comment) lines.push('### Ghi chú cá nhân', '', note.comment, '');
  }
  downloadFile(lines.join('\n'), 'text/markdown;charset=utf-8', 'md');
}

ui.search.addEventListener('input', () => { state.query = ui.search.value; render(); });
ui.sort.addEventListener('change', () => { state.sort = ui.sort.value; render(); });
for (const button of document.querySelectorAll('[data-filter]')) {
  button.addEventListener('click', () => { state.filter = button.dataset.filter; render(); });
}
$('#clear-tag').addEventListener('click', () => { state.tag = ''; render(); });
$('#reset-filters').addEventListener('click', () => {
  state.filter = 'all';
  state.tag = '';
  state.query = '';
  ui.search.value = '';
  render();
});
$('#sidebar-settings').addEventListener('click', () => chrome.runtime.openOptionsPage());
$('#header-settings').addEventListener('click', () => chrome.runtime.openOptionsPage());
$('#retry-load').addEventListener('click', refresh);
$('#account-link').addEventListener('click', () => { void openAccount().catch(error => notify(error.message, true)); });
$('#sync-now').addEventListener('click', async () => {
  if (syncBusy) return;
  syncBusy = true;
  $('#sync-now').disabled = true;
  try {
    const { account } = await request('ACCOUNT_SYNC');
    if (account?.syncStatus === 'error' || account?.requiresLogin) throw new Error(account.error || 'Chưa thể đồng bộ. Ghi chú trên máy vẫn được giữ.');
    if (account?.syncStatus === 'idle' && account.lastSyncedAt && !account.pendingCount) notify('Ghi chú đã được đồng bộ.');
    await refresh();
  } catch (error) { notify(error.message, true); }
  finally { syncBusy = false; await refresh(); }
});
$('#export-markdown').addEventListener('click', exportMarkdown);
$('#export-json').addEventListener('click', () => {
  downloadFile(JSON.stringify({ app: 'MindNote', version: 1, exportedAt: new Date().toISOString(), notes: state.notes.map(publicNote) }, null, 2), 'application/json;charset=utf-8', 'json');
});
$('#import-notes').addEventListener('click', () => {
  if (!state.loaded) return;
  $('#import-file').value = '';
  $('#import-file').click();
});
$('#import-file').addEventListener('change', async () => {
  const file = $('#import-file').files?.[0];
  if (!file) return;
  const trigger = $('#import-notes');
  trigger.disabled = true;
  try {
    if (file.size > 10 * 1024 * 1024) throw new Error('Hãy chọn tệp JSON không quá 10 MB.');
    let parsed;
    try { parsed = JSON.parse(await file.text()); }
    catch { throw new Error('Tệp chưa phải JSON hợp lệ. Hãy chọn bản JSON đã xuất từ MindNote.'); }
    const notes = Array.isArray(parsed) ? parsed : parsed?.app === 'MindNote' && parsed?.version === 1 ? parsed.notes : null;
    if (!Array.isArray(notes) || !notes.length) throw new Error('Tệp chưa có danh sách ghi chú MindNote để nhập.');
    if (notes.length > 1000) throw new Error('Mỗi lần nhập tối đa 1.000 ghi chú.');
    if (notes.some(note => !note || typeof note !== 'object' || Array.isArray(note) || typeof note.text !== 'string' || !note.text.trim())) {
      throw new Error('Có ghi chú thiếu nội dung trong tệp. Hãy kiểm tra tệp trước khi nhập. Chưa có dữ liệu nào thay đổi.');
    }
    pendingImportNotes = notes.map(publicNote);
    importScope = accountScope();
    $('#import-summary').textContent = `Tệp “${file.name}” có ${notes.length} ghi chú. MindNote sẽ thêm vào thư viện hiện tại sau khi bạn xác nhận.`;
    $('#import-target').textContent = state.account.user ? 'Nơi nhập: tài khoản ' + state.account.user.email : 'Nơi nhập: ghi chú trên trình duyệt này, chưa đăng nhập.';
    $('#import-error').hidden = true;
    ui.importDialog.showModal();
    $('#cancel-import').focus();
  } catch (error) { pendingImportNotes = null; notify(error.message, true); }
  finally { trigger.disabled = false; }
});
$('#cancel-import').addEventListener('click', () => ui.importDialog.close());
ui.importDialog.addEventListener('close', () => { pendingImportNotes = null; importScope = null; });
$('#import-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (!pendingImportNotes) return;
  const button = $('#confirm-import');
  button.disabled = true;
  $('#import-error').hidden = true;
  try {
    await assertScope(importScope);
    const result = await request('IMPORT_NOTES', { notes: pendingImportNotes, expectedAccountId: importScope });
    ui.importDialog.close();
    notify(`Đã nhập ${result.imported} ghi chú${result.skipped ? `, bỏ qua ${result.skipped} ghi chú trùng` : ''}.`);
    await refresh();
  } catch (error) { $('#import-error').textContent = error.message; $('#import-error').hidden = false; }
  finally { button.disabled = false; }
});
for (const selector of ['#close-edit', '#cancel-edit']) $(selector).addEventListener('click', () => ui.editDialog.close());
$('#cancel-delete').addEventListener('click', () => ui.deleteDialog.close());
$('#edit-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!editId) return;
  const tags = [...new Set($('#edit-tags').value.split(',').map((tag) => tag.trim().replace(/^#+\s*/, '')).filter(Boolean))];
  if (tags.length > 20 || tags.some((tag) => tag.length > 40)) {
    $('#edit-error').textContent = 'Vui lòng dùng tối đa 20 nhãn, mỗi nhãn không quá 40 ký tự.';
    $('#edit-error').hidden = false;
    return;
  }
  const button = $('#save-edit');
  button.disabled = true;
  $('#edit-error').hidden = true;
  try {
    await assertScope(editScope);
    await request('UPDATE_NOTE', { id: editId, patch: { comment: $('#edit-comment').value.trim(), tags }, expectedAccountId: editScope });
    ui.editDialog.close();
    notify('Đã lưu ghi chú và chủ đề.');
    await refresh();
  } catch (error) {
    $('#edit-error').textContent = error.message;
    $('#edit-error').hidden = false;
  } finally { button.disabled = false; }
});
$('#delete-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!deleteId) return;
  const button = $('#confirm-delete');
  button.disabled = true;
  $('#delete-error').hidden = true;
  try {
    await assertScope(deleteScope);
    await request('DELETE_NOTE', { id: deleteId, expectedAccountId: deleteScope });
    ui.deleteDialog.close();
    notify('Đã xóa ghi chú.');
    await refresh();
  } catch (error) {
    $('#delete-error').textContent = error.message;
    $('#delete-error').hidden = false;
  } finally { button.disabled = false; }
});
document.addEventListener('click', (event) => {
  for (const details of document.querySelectorAll('details[open]')) {
    if (!details.contains(event.target)) details.open = false;
  }
});
document.addEventListener('keydown', (event) => {
  const target = event.target;
  if (event.key === '/' && !(target instanceof HTMLInputElement) && !(target instanceof HTMLTextAreaElement) && !target.isContentEditable && !ui.editDialog.open && !ui.deleteDialog.open && !ui.importDialog.open) {
    event.preventDefault();
    ui.search.focus();
  }
});
chrome.storage.onChanged.addListener((_changes, area) => { if (area === 'local') void refresh(); });
window.addEventListener('hashchange', () => {
  pendingHash = readHash();
  focusLinkedNote();
});
void refresh();
