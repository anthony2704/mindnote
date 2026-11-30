import { captureSelection } from './capture.js';
import { highlightAnchor, clearHighlights, createAnchorIndex } from './anchor.js';
import { renderRichContent, richContentToMarkdown } from '../lib/rich-content.js';

let mounted = null;
let mounting = null;
let stylesheetPromise;

function element(tag, className = '', text = undefined) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(text, className = '', label = '') {
  const node = element('button', className, text);
  node.type = 'button';
  if (label) node.setAttribute('aria-label', label);
  return node;
}

function stylesheet() {
  if (!stylesheetPromise) stylesheetPromise = fetch(chrome.runtime.getURL('content/panel.css'))
    .then(response => { if (!response.ok) throw new Error('Không tải được giao diện MindNote.'); return response.text(); })
    .catch(error => { stylesheetPromise = null; throw error; });
  return stylesheetPromise;
}

function normalize(value) {
  return String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toLocaleLowerCase('vi');
}

function isEditable(node) {
  const parent = node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement;
  return Boolean(parent?.closest('input,textarea,select,[contenteditable]:not([contenteditable="false"]),[role="textbox"]'));
}

function normalizedQuote(text) {
  return String(text || '').replace(/\s+/g, ' ').trim();
}

function fallbackAnchor(note) {
  return note.anchor || { version: 1, exact: normalizedQuote(note.text), prefix: '', suffix: '' };
}

async function createPageTools() {
  const css = await stylesheet();
  const host = element('div');
  host.dataset.mindnoteRoot = '';
  host.style.setProperty('all', 'initial', 'important');
  host.style.setProperty('font-family', '-apple-system, BlinkMacSystemFont, "Segoe UI", Arial, sans-serif', 'important');
  host.style.setProperty('font-size', '14px', 'important');
  host.style.setProperty('line-height', '1.6', 'important');
  host.style.setProperty('color', '#20362c', 'important');
  host.style.setProperty('color-scheme', 'light', 'important');
  host.style.setProperty('position', 'fixed', 'important');
  host.style.setProperty('inset', '0', 'important');
  host.style.setProperty('pointer-events', 'none', 'important');
  host.style.setProperty('z-index', '2147483646', 'important');
  // Keep saved passages and account labels out of the host page's DOM access.
  const root = host.attachShadow({ mode: 'closed' });
  if ('adoptedStyleSheets' in root && typeof CSSStyleSheet === 'function') {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(css);
    root.adoptedStyleSheets = [sheet];
  } else {
    const style = element('style'); style.textContent = css; root.append(style);
  }

  const floating = element('div', 'floating-toolbar');
  floating.id = 'mindnote-toolbar';
  floating.hidden = true;
  floating.setAttribute('role', 'toolbar');
  floating.setAttribute('aria-label', 'Lưu đoạn văn bản đã chọn');
  const save = button('Lưu', 'selection-save', 'Lưu đoạn đã chọn vào MindNote');
  save.id = 'mindnote-save';
  const floatingOpen = button('▤', 'selection-open', 'Mở ghi chú của trang này');
  floatingOpen.title = 'Ghi chú của trang này';
  floating.append(save, floatingOpen);

  const toggle = button('', 'page-toggle', 'Mở ghi chú MindNote của trang này');
  toggle.id = 'mindnote-toggle';
  toggle.title = 'Ghi chú của trang này';
  const toggleMark = element('span', 'toggle-mark', 'm'); toggleMark.setAttribute('aria-hidden', 'true');
  const toggleLabel = element('span', '', 'MindNote');
  const toggleCount = element('span', 'toggle-count', '0');
  toggle.append(toggleMark, toggleLabel, toggleCount);
  toggle.setAttribute('aria-expanded', 'false');
  toggle.setAttribute('aria-controls', 'mindnote-sidebar');

  const sidebar = element('aside', 'sidebar');
  sidebar.id = 'mindnote-sidebar';
  sidebar.hidden = true;
  sidebar.setAttribute('aria-label', 'Ghi chú MindNote trên trang này');
  const header = element('header', 'panel-header');
  const brand = element('div', 'panel-brand');
  const brandMark = element('span', 'brand-mark', 'm'); brandMark.setAttribute('aria-hidden', 'true');
  brand.append(brandMark, element('span', '', 'MindNote'));
  const close = button('×', 'icon-button', 'Đóng ghi chú trên trang');
  close.id = 'mindnote-close';
  header.append(brand, close);
  const introduction = element('div', 'panel-intro');
  introduction.append(element('p', 'eyebrow', 'GIỮ LẠI NGAY KHI ĐỌC'), element('h2', '', 'Một trang, những điều hay.'));
  const pageTitle = element('p', 'page-title', document.title || location.hostname);
  introduction.append(pageTitle);
  const searchLabel = element('label', 'search-label');
  const search = element('input');
  search.id = 'mindnote-search';
  search.type = 'search'; search.placeholder = 'Tìm trong ghi chú của trang…'; search.autocomplete = 'off';
  search.setAttribute('aria-label', 'Tìm trong ghi chú của trang này');
  searchLabel.append(element('span', 'search-symbol', '⌕'), search);
  const summary = element('div', 'panel-summary');
  const count = element('span', '', 'Đang mở ghi chú…');
  const accountLabel = element('span', 'account-label', 'Lưu trên máy');
  summary.append(count, accountLabel);
  const panelMessage = element('p', 'panel-message');
  panelMessage.hidden = true; panelMessage.setAttribute('role', 'status'); panelMessage.setAttribute('aria-live', 'polite');
  const list = element('div', 'notes-list');
  list.id = 'mindnote-notes'; list.setAttribute('aria-busy', 'true');
  const empty = element('div', 'empty-state');
  empty.hidden = true;
  const emptySymbol = element('span', 'empty-symbol', '“'); emptySymbol.setAttribute('aria-hidden', 'true');
  const emptyHeading = element('h3', '', 'Bắt đầu từ một câu hay.');
  const emptyCopy = element('p', '', 'Bôi đen đoạn muốn giữ, rồi bấm Lưu. Ghi chú và đường dẫn nguồn sẽ ở đây.');
  empty.append(emptySymbol, emptyHeading, emptyCopy);
  const footer = element('footer', 'panel-footer');
  const library = button('Mở toàn bộ thư viện ↗', 'library-button'); library.id = 'mindnote-library';
  footer.append(element('span', '', 'Đọc trước. Ghi nhớ theo cách của bạn.'), library);
  sidebar.append(header, introduction, searchLabel, summary, panelMessage, list, empty, footer);
  const toast = element('div', 'toast'); toast.hidden = true; toast.setAttribute('role', 'status'); toast.setAttribute('aria-live', 'polite');
  root.append(floating, toggle, sidebar, toast);
  document.documentElement.append(host);

  const state = { notes: [], account: {}, loaded: false, busy: false, disposed: false, snapshot: null, snapshotUrl: '', url: location.href, refreshVersion: 0, query: '', sidebarOpen: false, uiRestorePending: true, restoreAttempts: 0, hasUnresolved: false };
  const timers = new Set();
  let toastTimer, selectionTimer, restoreTimer, reconnectTimer;
  let lastFocus = null;
  let restoring = false;
  let sidebarWrite = Promise.resolve();
  let reconnectWindow = 0, reconnectAttempts = 0;
  let observedDocumentElement = document.documentElement;
  let observedBody = document.body;
  const explicitStatuses = new Map();
  const dateFormatter = new Intl.DateTimeFormat('vi-VN', { day: '2-digit', month: '2-digit' });

  function later(callback, delay) {
    const timer = setTimeout(() => { timers.delete(timer); if (!state.disposed) callback(); }, delay);
    timers.add(timer); return timer;
  }
  function cancel(timer) { if (timer) { clearTimeout(timer); timers.delete(timer); } }
  async function request(type, payload = {}) {
    let result;
    try { result = await chrome.runtime.sendMessage({ type, ...payload }); }
    catch { throw new Error('MindNote chưa sẵn sàng hoặc vừa được tải lại. Hãy tải lại trang rồi thử lại.'); }
    if (!result?.ok) throw new Error(result?.error || 'Chưa thực hiện được. Bạn thử lại nhé.');
    return result;
  }
  function notify(message, error = false) {
    cancel(toastTimer);
    toast.textContent = message;
    toast.classList.toggle('is-error', error);
    toast.hidden = false;
    toastTimer = later(() => { toast.hidden = true; }, error ? 6500 : 3500);
  }
  function hideFloating() {
    if (state.busy) return;
    floating.hidden = true;
    state.snapshot = null;
  }
  function rememberSidebar(open) {
    // Preserve click order if opening and closing happen while a storage write
    // is still in flight. A disabled instance must not enqueue fresh UI state.
    sidebarWrite = sidebarWrite.catch(() => {}).then(async () => {
      if (state.disposed) return;
      await request('PAGE_SET_SIDEBAR_STATE', { open });
    }).catch(() => { /* Page tools remain usable if session state is temporarily unavailable. */ });
  }
  function openSidebar({ focus = true, persist = true, refresh: shouldRefresh = true } = {}) {
    if (state.disposed) return;
    if (persist) { state.uiRestorePending = false; rememberSidebar(true); }
    lastFocus = root.activeElement || document.activeElement;
    state.sidebarOpen = true;
    sidebar.hidden = false; toggle.hidden = true;
    toggle.setAttribute('aria-expanded', 'true');
    if (focus) close.focus({ preventScroll: true });
    if (shouldRefresh) void refresh();
  }
  function closeSidebar() {
    if (state.disposed) return;
    state.uiRestorePending = false;
    rememberSidebar(false);
    state.sidebarOpen = false;
    sidebar.hidden = true; toggle.hidden = false;
    toggle.setAttribute('aria-expanded', 'false');
    if (lastFocus?.isConnected && typeof lastFocus.focus === 'function') lastFocus.focus({ preventScroll: true });
  }
  function showPanelMessage(message, error = false) {
    panelMessage.textContent = message;
    panelMessage.classList.toggle('is-error', error);
    panelMessage.hidden = !message;
  }

  function locate(note, { showNotice = true } = {}) {
    let result;
    try { result = highlightAnchor(fallbackAnchor(note), { id: note.id, scroll: true, doc: document }); }
    catch { result = { status: 'not_found' }; }
    const status = result?.status || 'not_found';
    explicitStatuses.set(note.id, status);
    if (showNotice) {
      if (status === 'found') notify('Đã mở đúng đoạn đã lưu.');
      else if (status === 'ambiguous') notify('Có nhiều đoạn giống nhau. MindNote chưa xác định được đúng đoạn gốc.', true);
      else if (status === 'unsupported') notify('Trang này chưa cho phép tô lại đoạn nguồn. Nội dung đã lưu vẫn được giữ.', true);
      else notify('Chưa tìm thấy đoạn gốc; trang có thể đã thay đổi hoặc chưa tải xong. Nội dung đã lưu vẫn được giữ.', true);
    }
    render();
    return { ok: true, status };
  }

  function renderNote(note) {
    const scope = state.account.user?.id || null;
    const card = element('article', 'note-card'); card.dataset.noteId = note.id;
    const meta = element('div', 'note-meta');
    const created = new Date(note.createdAt);
    const date = element('time', '', Number.isNaN(created.getTime()) ? 'Đã lưu' : dateFormatter.format(created));
    if (!Number.isNaN(created.getTime())) date.dateTime = created.toISOString();
    meta.append(date);
    if (note.reviewed) meta.append(element('span', 'reviewed-badge', 'Đã đọc lại'));
    card.append(meta);
    const body = element('div', 'note-body');
    if (!renderRichContent(body, note.content, note.text)) body.classList.add('is-plain');
    const shouldCollapse = note.text.length > 700 || note.text.split('\n').length > 9;
    if (shouldCollapse) body.classList.add('is-collapsed');
    card.append(body);
    if (shouldCollapse) {
      const expand = button('Đọc đầy đủ ↓', 'expand-button'); expand.setAttribute('aria-expanded', 'false');
      expand.addEventListener('click', () => {
        const collapsed = body.classList.toggle('is-collapsed');
        expand.textContent = collapsed ? 'Đọc đầy đủ ↓' : 'Thu gọn ↑'; expand.setAttribute('aria-expanded', String(!collapsed));
      });
      card.append(expand);
    }
    if (note.comment) card.append(element('p', 'note-comment', note.comment));
    if (note.tags?.length) {
      const tags = element('div', 'note-tags');
      for (const tag of note.tags) tags.append(element('span', '', '# ' + tag));
      card.append(tags);
    }
    const sourceStatus = explicitStatuses.get(note.id);
    if (sourceStatus && sourceStatus !== 'found') card.append(element('p', 'source-warning', sourceStatus === 'ambiguous'
      ? 'Có nhiều đoạn giống nhau, chưa thể chọn đúng đoạn gốc.'
      : 'Chưa tìm thấy đoạn gốc. Trang có thể đã thay đổi hoặc đang tải.'));
    const actions = element('div', 'note-actions');
    const source = button('Tìm trên trang', 'text-button'); source.addEventListener('click', () => locate(note));
    const copy = button('Sao chép', 'text-button');
    copy.addEventListener('click', async () => {
      copy.disabled = true;
      try {
        await navigator.clipboard.writeText(richContentToMarkdown(note.content, note.text));
        notify('Đã sao chép nội dung ghi chú.');
      } catch { notify('Chưa sao chép được. Bạn có thể mở ghi chú trong thư viện.', true); }
      finally { copy.disabled = false; }
    });
    const reviewed = button(note.reviewed ? '✓ Đã đọc' : 'Đã đọc', 'text-button review-button');
    reviewed.setAttribute('aria-pressed', String(Boolean(note.reviewed)));
    reviewed.addEventListener('click', async () => {
      reviewed.disabled = true;
      try {
        await request('PAGE_UPDATE_NOTE', { id: note.id, patch: { reviewed: !note.reviewed }, expectedAccountId: scope });
        await refresh();
      } catch (error) { notify(error.message, true); }
      finally { reviewed.disabled = false; }
    });
    actions.append(source, copy, reviewed); card.append(actions);
    return card;
  }

  function render() {
    if (state.disposed) return;
    const terms = normalize(state.query.trim()).split(/\s+/).filter(Boolean);
    const visible = state.notes.filter(note => {
      const text = normalize([note.text, note.comment, ...(note.tags || [])].join(' '));
      return terms.every(term => text.includes(term));
    });
    count.textContent = terms.length ? `${visible.length} / ${state.notes.length} ghi chú` : `${state.notes.length} ghi chú trên trang`;
    toggleCount.textContent = String(state.notes.length);
    list.replaceChildren(...visible.slice(0, 100).map(renderNote));
    list.setAttribute('aria-busy', 'false');
    empty.hidden = !state.loaded || visible.length > 0;
    emptyHeading.textContent = state.notes.length ? 'Chưa có ghi chú phù hợp.' : 'Bắt đầu từ một câu hay.';
    emptyCopy.textContent = state.notes.length ? 'Thử một từ khóa khác để tìm trong những đoạn đã lưu trên trang này.' : 'Bôi đen đoạn muốn giữ, rồi bấm Lưu. Ghi chú và đường dẫn nguồn sẽ ở đây.';
    if (visible.length > 100) list.append(element('p', 'list-limit', 'Mở thư viện để xem đầy đủ các ghi chú còn lại.'));
    const account = state.account;
    accountLabel.textContent = !account.user ? 'Lưu trên máy' : account.syncStatus === 'syncing' ? 'Đang đồng bộ…' : account.syncStatus === 'error' ? 'Chờ kết nối' : account.syncStatus === 'auth_required' ? 'Cần đăng nhập lại' : account.pendingCount ? 'Chờ đồng bộ' : account.lastSyncedAt ? 'Đã đồng bộ' : 'Theo tài khoản';
    accountLabel.title = account.error || (account.user?.email || 'Dùng ngay, không cần đăng nhập');
    save.disabled = state.busy || !state.loaded;
  }

  function restoreHighlights() {
    if (state.disposed || restoring || !state.loaded) return;
    restoring = true;
    state.hasUnresolved = false;
    try {
      clearHighlights(document);
      if (!state.notes.some(note => note.anchor?.exact)) return;
      const index = createAnchorIndex(document);
      for (const note of state.notes.slice(0, 30)) {
        if (!note.anchor?.exact) continue;
        try {
          const result = highlightAnchor(note.anchor, { id: note.id, scroll: false, doc: document, index });
          if (result?.status !== 'found') state.hasUnresolved = true;
        } catch { state.hasUnresolved = true; }
      }
    } catch { state.hasUnresolved = true; }
    finally { restoring = false; }
  }

  async function refresh() {
    if (state.disposed) return;
    const version = ++state.refreshVersion;
    const requestedUrl = location.href;
    try {
      const result = await request('PAGE_GET_STATE');
      if (state.disposed || version !== state.refreshVersion || requestedUrl !== location.href) return;
      const nextScope = result.account?.user?.id || null;
      if ((state.account.user?.id || null) !== nextScope) {
        explicitStatuses.clear(); state.snapshot = null; floating.hidden = true;
      }
      state.notes = Array.isArray(result.notes) ? result.notes : [];
      state.account = result.account || {};
      state.loaded = true;
      if (state.uiRestorePending) {
        state.uiRestorePending = false;
        if (result.pageTools?.sidebarOpen === true) openSidebar({ focus: false, persist: false, refresh: false });
      }
      pageTitle.textContent = document.title || location.hostname;
      showPanelMessage(''); render(); restoreHighlights();
      return true;
    } catch (error) {
      if (state.disposed || version !== state.refreshVersion) return;
      showPanelMessage(error.message, true);
      list.setAttribute('aria-busy', 'false');
      count.textContent = state.loaded ? `${state.notes.length} ghi chú trên trang` : 'Chưa mở được ghi chú';
      save.disabled = !state.loaded;
      return false;
    }
  }

  function captureCurrentSelection() {
    if (state.disposed || state.busy) return;
    const selection = window.getSelection();
    const active = document.activeElement;
    if (!selection || selection.isCollapsed || !selection.rangeCount || !selection.toString().trim() ||
        host.contains(selection.anchorNode) || selection.anchorNode?.getRootNode() === root ||
        isEditable(selection.anchorNode) || isEditable(selection.focusNode) || isEditable(active) || root.activeElement) {
      hideFloating(); return;
    }
    let snapshot;
    try { snapshot = captureSelection(document); }
    catch { hideFloating(); return; }
    if (!snapshot?.text?.trim()) { hideFloating(); return; }
    const rects = [...selection.getRangeAt(0).getClientRects()].filter(rect => rect.width > 0 && rect.height > 0);
    const rect = rects.at(-1) || selection.getRangeAt(0).getBoundingClientRect();
    if (!rect || rect.bottom < 0 || rect.top > innerHeight) { hideFloating(); return; }
    state.snapshot = snapshot; state.snapshotUrl = location.href;
    save.textContent = 'Lưu'; save.disabled = !state.loaded;
    floating.hidden = false;
    const width = floating.getBoundingClientRect().width || 108;
    const height = floating.getBoundingClientRect().height || 40;
    let left = Math.max(8, Math.min(rect.right - width, innerWidth - width - 8));
    const sidebarWidth = state.sidebarOpen ? sidebar.getBoundingClientRect().width : 0;
    if (sidebarWidth && left + width > innerWidth - sidebarWidth - 8) left = Math.max(8, innerWidth - sidebarWidth - width - 8);
    const top = rect.bottom + height + 12 <= innerHeight ? rect.bottom + 8 : Math.max(8, rect.top - height - 8);
    floating.style.left = `${Math.round(left)}px`;
    floating.style.top = `${Math.round(top)}px`;
  }

  function selectionEvent(event) {
    if (event?.composedPath().includes(host)) return;
    cancel(selectionTimer);
    selectionTimer = later(captureCurrentSelection, 0);
  }
  function downEvent(event) {
    if (!event.composedPath().includes(host)) hideFloating();
  }
  function keyEvent(event) {
    if (event.key === 'Escape') { hideFloating(); if (state.sidebarOpen) closeSidebar(); }
  }
  function scrollEvent(event) {
    if (event?.composedPath?.().includes(host)) return;
    if (!state.busy) hideFloating();
  }

  async function saveSnapshot() {
    if (!state.loaded || state.busy || !state.snapshot) return;
    if (state.snapshotUrl !== location.href) { hideFloating(); notify('Trang đã thay đổi. Hãy chọn lại đoạn muốn lưu.', true); return; }
    const note = state.snapshot;
    const expectedAccountId = state.account.user?.id || null;
    state.busy = true; save.disabled = true; save.textContent = 'Đang lưu…';
    try {
      await request('PAGE_SAVE_SELECTION', { note, expectedAccountId });
      save.textContent = 'Đã lưu';
      notify('Đã giữ lại đoạn này trong MindNote.');
      state.snapshot = null;
      await refresh();
      later(() => { floating.hidden = true; save.textContent = 'Lưu'; }, 1000);
    } catch (error) {
      save.textContent = 'Thử lại'; notify(error.message, true);
    } finally { state.busy = false; save.disabled = !state.loaded; }
  }

  floating.addEventListener('mousedown', event => event.preventDefault());
  save.addEventListener('click', saveSnapshot);
  floatingOpen.addEventListener('click', () => openSidebar());
  toggle.addEventListener('click', () => openSidebar());
  close.addEventListener('click', closeSidebar);
  search.addEventListener('input', () => { state.query = search.value; render(); });
  library.addEventListener('click', async () => {
    try { await request('PAGE_OPEN_LIBRARY'); } catch (error) { notify(error.message, true); }
  });
  root.addEventListener('focusin', event => {
    if (!state.busy && !floating.contains(event.composedPath()[0])) floating.hidden = true;
  });
  document.addEventListener('pointerup', selectionEvent, true);
  document.addEventListener('mouseup', selectionEvent, true);
  document.addEventListener('keyup', selectionEvent, true);
  document.addEventListener('pointerdown', downEvent, true);
  document.addEventListener('keydown', keyEvent, true);
  window.addEventListener('scroll', scrollEvent, true);
  window.addEventListener('resize', scrollEvent);

  const messageListener = (message, sender, respond) => {
    if (sender.id !== chrome.runtime.id) return false;
    if (message?.type === 'MINDNOTE_NOTES_CHANGED') { void refresh(); respond({ ok: true }); return false; }
    if (message?.type === 'MINDNOTE_OPEN_SIDEBAR') { openSidebar(); respond({ ok: true }); return false; }
    if (message?.type === 'MINDNOTE_LOCATE') {
      if (!message.note?.id || !message.note?.text) { respond({ ok: false, error: 'Chưa có ghi chú để mở.' }); return false; }
      void (async () => {
        openSidebar({ focus: false, refresh: false });
        const refreshed = await refresh();
        const sameAccount = message.expectedAccountId === undefined || message.expectedAccountId === (state.account.user?.id || null);
        const current = state.notes.find(note => note.id === message.note.id);
        if (!refreshed || !sameAccount || !current) {
          respond({ ok: false, status: 'not_found', error: 'Tài khoản hoặc ghi chú đã thay đổi. Hãy mở lại nguồn từ thư viện.' }); return;
        }
        respond(locate(current));
      })().catch(() => respond({ ok: false, status: 'not_found', error: 'Chưa thể mở đoạn nguồn. Hãy thử lại từ thư viện.' }));
      return true;
    }
    if (message?.type === 'MINDNOTE_DISABLE') { api.destroy(); respond({ ok: true }); return false; }
    if (message?.type === 'MINDNOTE_DISABLE_SITE') {
      const origin = `${location.protocol}//${location.hostname}/*`;
      const disabled = Array.isArray(message.origins) && message.origins.includes(origin);
      if (disabled) api.destroy();
      respond({ ok: true, disabled }); return false;
    }
    return false;
  };
  chrome.runtime.onMessage.addListener(messageListener);
  const locationTimer = setInterval(() => {
    if (state.disposed || location.href === state.url) return;
    state.url = location.href; state.restoreAttempts = 0; state.query = ''; search.value = '';
    state.notes = []; state.loaded = false; explicitStatuses.clear(); hideFloating(); clearHighlights(document);
    void refresh();
  }, 1000);
  const observer = new MutationObserver(() => {
    if (state.disposed || !state.hasUnresolved || state.restoreAttempts >= 5 || restoreTimer) return;
    restoreTimer = later(() => {
      restoreTimer = null; state.restoreAttempts++; restoreHighlights();
    }, 1200);
  });
  if (document.body) observer.observe(document.body, { childList: true, subtree: true, characterData: true });

  function ensureConnected({ force = false } = {}) {
    if (state.disposed || !document.documentElement) return false;
    if (!host.isConnected) {
      const now = Date.now();
      if (force || now - reconnectWindow > 10000) { reconnectWindow = now; reconnectAttempts = 0; }
      // A hydration pass can remove extension DOM. Repair that once per task,
      // while avoiding an endless observer fight with a page deleting it.
      if (!force && reconnectAttempts >= 6) return false;
      reconnectAttempts++;
      document.documentElement.append(host);
    }
    if (document.documentElement !== observedDocumentElement) {
      observedDocumentElement = document.documentElement;
      connectionObserver.disconnect();
      connectionObserver.observe(document, { childList: true });
      connectionObserver.observe(observedDocumentElement, { childList: true });
    }
    if (document.body !== observedBody) {
      observedBody = document.body;
      observer.disconnect();
      if (observedBody) observer.observe(observedBody, { childList: true, subtree: true, characterData: true });
      state.restoreAttempts = 0;
      restoreHighlights();
    }
    return host.isConnected;
  }
  const connectionObserver = new MutationObserver(() => {
    if (state.disposed || reconnectTimer || host.isConnected && document.documentElement === observedDocumentElement && document.body === observedBody) return;
    reconnectTimer = later(() => { reconnectTimer = null; ensureConnected(); }, 0);
  });
  connectionObserver.observe(document, { childList: true });
  connectionObserver.observe(document.documentElement, { childList: true });

  const api = {
    openSidebar, closeSidebar, refresh,
    ensureConnected: () => ensureConnected({ force: true }),
    destroy() {
      if (state.disposed) return;
      state.disposed = true;
      observer.disconnect(); connectionObserver.disconnect(); clearInterval(locationTimer);
      for (const timer of timers) clearTimeout(timer); timers.clear();
      document.removeEventListener('pointerup', selectionEvent, true);
      document.removeEventListener('mouseup', selectionEvent, true);
      document.removeEventListener('keyup', selectionEvent, true);
      document.removeEventListener('pointerdown', downEvent, true);
      document.removeEventListener('keydown', keyEvent, true);
      window.removeEventListener('scroll', scrollEvent, true);
      window.removeEventListener('resize', scrollEvent);
      chrome.runtime.onMessage.removeListener(messageListener);
      clearHighlights(document); host.remove();
      if (mounted === api) mounted = null;
    },
  };
  void refresh();
  later(() => { if (state.hasUnresolved) { state.restoreAttempts++; restoreHighlights(); } }, 700);
  later(() => { if (state.hasUnresolved) { state.restoreAttempts++; restoreHighlights(); } }, 2500);
  return api;
}

export async function mountPageTools({ openSidebar = false } = {}) {
  if (!mounted) {
    if (!mounting) mounting = createPageTools().then(api => { mounted = api; return api; }).finally(() => { mounting = null; });
    await mounting;
  }
  mounted.ensureConnected();
  if (openSidebar) mounted.openSidebar();
  return mounted;
}

export function destroyPageTools() {
  mounted?.destroy();
}
