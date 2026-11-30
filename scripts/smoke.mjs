// Run with an isolated Edge profile. Never touches the user's browser profile.
import { spawn } from 'node:child_process';
import { mkdir, readdir, readFile, writeFile, copyFile, access } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';

const root = fileURLToPath(new URL('../', import.meta.url));
const artifacts = path.join(root, '.tmp', `smoke-${Date.now()}`);
const profile = path.join(artifacts, 'profile');
await mkdir(profile, { recursive: true });
const fixtureEnabled = process.env.MINDNOTE_ACCOUNT_TEST_FIXTURE === '1';
let extensionRoot = root;
async function assertOptionalProductionAccess() {
  const productionManifest = JSON.parse(await readFile(path.join(root, 'manifest.json'), 'utf8'));
  assert.ok(productionManifest.optional_host_permissions?.includes('http://127.0.0.1/*'), 'Production loopback permission remains optional');
  assert.ok(!productionManifest.host_permissions?.some(origin => origin.includes('127.0.0.1') || origin.includes('localhost')), 'Production manifest does not require loopback host permission');
  return productionManifest;
}
if (fixtureEnabled) {
  assert.equal(process.env.MINDNOTE_ACCOUNT_SMOKE, '1', 'The isolated account fixture is only used for the account smoke stage');
  const productionManifest = await assertOptionalProductionAccess();
  extensionRoot = path.join(artifacts, 'extension');
  const runtimeFiles = [
    'background.js', 'config.js', 'styles.css',
    'popup.html', 'popup.css', 'popup.js', 'library.html', 'library.css', 'library.js',
    'options.html', 'options.css', 'options.js',
    'lib/model.js', 'lib/sync.js', 'lib/account-client.js', 'lib/telegram.js', 'lib/rich-content.js', 'lib/page-tools.js',
    'content/main.js', 'content/loader.js', 'content/capture.js', 'content/anchor.js', 'content/panel.css',
    'icons/icon16.png', 'icons/icon32.png', 'icons/icon48.png', 'icons/icon128.png',
  ];
  for (const filename of runtimeFiles) {
    const destination = path.join(extensionRoot, filename);
    await mkdir(path.dirname(destination), { recursive: true });
    await copyFile(path.join(root, filename), destination);
  }
  const fixtureManifest = { ...productionManifest,
    host_permissions: [...(productionManifest.host_permissions || []), 'http://127.0.0.1/*'],
    optional_host_permissions: productionManifest.optional_host_permissions.filter(origin => origin !== 'http://127.0.0.1/*'),
  };
  await writeFile(path.join(extensionRoot, 'manifest.json'), JSON.stringify(fixtureManifest, null, 2));
  console.log('Using an isolated test fixture with loopback access; the production manifest keeps account access optional.');
}
const candidates = [process.env.MINDNOTE_BROWSER, 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'].filter(Boolean);
let executable;
for (const candidate of candidates) { try { await access(candidate); executable = candidate; break; } catch {} }
if (!executable) throw new Error('Set MINDNOTE_BROWSER to an extension-capable Chromium browser executable.');

class CDP {
  constructor(url) {
    this.next = 1;
    this.pending = new Map();
    this.errors = [];
    this.ws = new WebSocket(url);
    this.opened = new Promise((resolve, reject) => { this.ws.addEventListener('open', resolve, { once: true }); this.ws.addEventListener('error', reject, { once: true }); });
    this.ws.addEventListener('message', event => {
      const data = JSON.parse(event.data);
      if (data.id) {
        const item = this.pending.get(data.id);
        if (item) { this.pending.delete(data.id); clearTimeout(item.timer); data.error ? item.reject(new Error(data.error.message)) : item.resolve(data.result); }
      } else if (data.method === 'Runtime.exceptionThrown') this.errors.push(data.params.exceptionDetails.text);
    });
  }
  async call(method, params = {}) {
    await this.opened;
    const id = this.next++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`CDP timeout: ${method}`)); }, 15000);
      this.pending.set(id, { resolve, reject, timer });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async evaluate(expression) {
    const result = await this.call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    return result.result.value;
  }
  close() { this.ws.close(); }
}

async function waitFor(operation, label, timeout = 15000) {
  const end = Date.now() + timeout;
  let lastError;
  while (Date.now() < end) {
    try { const result = await operation(); if (result) return result; } catch (error) { lastError = error; }
    await delay(120);
  }
  throw new Error(`Timed out waiting for ${label}${lastError ? ': ' + lastError.message : ''}`);
}

const browser = spawn(executable, [
  '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
  ...(process.env.MINDNOTE_NO_SANDBOX === '1' ? ['--no-sandbox', '--disable-gpu-sandbox', '--in-process-gpu'] : []),
  '--remote-debugging-port=0', '--remote-allow-origins=*',
  `--user-data-dir=${profile}`, `--disable-extensions-except=${extensionRoot}`, `--load-extension=${extensionRoot}`, 'about:blank',
], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
let browserLog = '';
browser.stderr.on('data', chunk => { browserLog = (browserLog + chunk.toString()).slice(-12000); });
let browserCdp;
let accountService;
const pages = [];
try {
  if (process.env.MINDNOTE_ACCOUNT_SMOKE === '1') {
    const { ACCOUNT_API_BASE } = await import('../config.js');
    if (ACCOUNT_API_BASE.replace(/\/$/, '') !== 'http://127.0.0.1:8787') {
      throw new Error('Account smoke only runs against http://127.0.0.1:8787. Restore the local developer configuration before running; public account services are never used by this test.');
    }
    const { createMindNoteServer } = await import('../server/app.mjs');
    accountService = createMindNoteServer({ dbPath: path.join(artifacts, 'account.sqlite') });
    await new Promise((resolve, reject) => {
      const fail = error => reject(new Error(`Cannot start isolated account smoke server on 127.0.0.1:8787: ${error.code || error.message}. Stop your own development server before rerunning; no existing server was changed.`));
      accountService.server.once('error', fail);
      accountService.server.listen(8787, '127.0.0.1', () => { accountService.server.off('error', fail); resolve(); });
    });
    console.log('Started isolated account smoke service at 127.0.0.1:8787.');
  }
  const port = await waitFor(async () => Number((await readFile(path.join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]), 'browser debugging port');
  const base = `http://127.0.0.1:${port}`;
  const version = await (await fetch(`${base}/json/version`, { signal: AbortSignal.timeout(3000) })).json();
  console.log(`Connected to ${version.Browser}.`);
  browserCdp = new CDP(version.webSocketDebuggerUrl);
  await browserCdp.opened;
  const downloadPath = path.join(artifacts, 'downloads');
  await mkdir(downloadPath, { recursive: true });
  await browserCdp.call('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath });
  const worker = await waitFor(async () => {
    const targets = await (await fetch(`${base}/json/list`, { signal: AbortSignal.timeout(3000) })).json();
    for (const candidate of targets.filter(target => target.type === 'service_worker' && target.url.endsWith('/background.js'))) {
      const candidateCdp = new CDP(candidate.webSocketDebuggerUrl);
      try {
        const name = await candidateCdp.evaluate('chrome.runtime.getManifest().name');
        if (name.startsWith('MindNote')) return candidate;
      } finally { candidateCdp.close(); }
    }
    return null;
  }, 'MindNote extension service worker');
  const workerUrl = new URL(worker.url);
  const extensionOrigin = `${workerUrl.protocol}//${workerUrl.host}`;
  console.log(`Loaded MindNote in ${version.Browser}.`);
  async function openPage(filename, width = 1360, height = 960) {
    const { targetId } = await browserCdp.call('Target.createTarget', { url: `${extensionOrigin}/${filename}` });
    const target = await waitFor(async () => (await (await fetch(`${base}/json/list`, { signal: AbortSignal.timeout(3000) })).json()).find(item => item.id === targetId), filename + ' debugging target');
    const page = new CDP(target.webSocketDebuggerUrl);
    pages.push(page);
    await page.call('Runtime.enable');
    await page.call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    await waitFor(() => page.evaluate("document.readyState === 'complete'"), filename);
    return page;
  }
  const library = await openPage('library.html');
  await waitFor(() => library.evaluate("!document.querySelector('#empty-state').hidden"), 'empty library');
  assert.equal(await library.evaluate("document.querySelectorAll('.note-card').length"), 0);
  assert.equal(await library.evaluate("document.querySelector('#account-link').textContent"), 'Đăng nhập để đồng bộ');
  assert.equal(await library.evaluate("document.querySelector('#sync-now').hidden"), true);
  const input = { type: 'SAVE_NOTE', text: 'Học lập trình mỗi ngày 🌱\n<script>window.injected=true</script>', title: 'Đọc và ghi nhớ', url: 'https://example.com/bai-viet', tags: ['học tập'], comment: 'Áp dụng ngay hôm nay' };
  const saved = await library.evaluate(`chrome.runtime.sendMessage(${JSON.stringify(input)})`);
  assert.equal(saved.ok, true);
  assert.equal(saved.note.text, input.text);
  await waitFor(() => library.evaluate("document.querySelectorAll('.note-card').length === 1"), 'saved note card');
  assert.equal(await library.evaluate("Boolean(window.injected) || Boolean(document.querySelector('.note-card script'))"), false);
  await library.evaluate("document.querySelector('#search').value='lap trinh'; document.querySelector('#search').dispatchEvent(new Event('input'));");
  assert.equal(await library.evaluate("document.querySelectorAll('.note-card').length"), 1);
  await library.evaluate("document.querySelector('#search').value='khongtimthay'; document.querySelector('#search').dispatchEvent(new Event('input'));");
  assert.equal(await library.evaluate("document.querySelectorAll('.note-card').length"), 0);
  await library.evaluate("document.querySelector('#reset-filters').click(); document.querySelector('.note-menu').open=true; [...document.querySelectorAll('.note-card button')].find(b=>b.textContent==='Chỉnh sửa ghi chú').click()");
  await waitFor(() => library.evaluate("document.querySelector('#edit-dialog').open"), 'edit dialog');
  await library.evaluate("document.querySelector('#edit-comment').value='Đã chỉnh sửa từ giao diện'; document.querySelector('#edit-tags').value='lập trình, ý tưởng'; document.querySelector('#save-edit').click()");
  await waitFor(() => library.evaluate("!document.querySelector('#edit-dialog').open && document.querySelector('.note-comment')?.textContent === 'Đã chỉnh sửa từ giao diện'"), 'saved metadata');
  await library.evaluate("document.querySelector('.note-actions > button').click()");
  await waitFor(() => library.evaluate("document.querySelector('#count-reviewed').textContent === '1'"), 'review status');
  await library.evaluate("document.querySelector('[data-filter=unreviewed]').click()");
  assert.equal(await library.evaluate("document.querySelectorAll('.note-card').length"), 0);
  await library.evaluate("document.querySelector('[data-filter=all]').click()");
  for (const note of [
    { text: 'Một ý tưởng hay chỉ có ích khi bạn tìm lại được đúng lúc.', title: 'Những điều muốn giữ', url: 'https://example.com/y-tuong', tags: ['ý tưởng'] },
    { text: 'Lưu lại điều đáng nhớ. Dành một chút thời gian để đọc lại.', title: 'Ghi chú nhanh', tags: ['thói quen'] },
  ]) assert.equal((await library.evaluate(`chrome.runtime.sendMessage(${JSON.stringify({ type: 'SAVE_NOTE', ...note })})`)).ok, true);
  await waitFor(() => library.evaluate("document.querySelectorAll('.note-card').length === 3"), 'all notes');
  await library.evaluate("document.querySelector('#search').value='lap trinh'; document.querySelector('#search').dispatchEvent(new Event('input')); document.querySelector('#export-json').click()");
  const jsonExport = await waitFor(async () => (await readdir(downloadPath)).find(name => name.endsWith('.json')), 'JSON export');
  const exported = JSON.parse(await readFile(path.join(downloadPath, jsonExport), 'utf8'));
  assert.equal(exported.notes.length, 3, 'Export includes all notes even with a search active');
  assert.equal(Object.hasOwn(exported, 'settings'), false);
  assert.equal(JSON.stringify(exported).includes('botToken'), false);
  assert.ok(exported.notes.every(note => !Object.hasOwn(note, 'sync') && !Object.hasOwn(note, 'delivery')));
  await library.evaluate("document.querySelector('#export-markdown').click(); document.querySelector('#reset-filters').click()");
  const markdownExport = await waitFor(async () => (await readdir(downloadPath)).find(name => name.endsWith('.md')), 'Markdown export');
  const markdown = await readFile(path.join(downloadPath, markdownExport), 'utf8');
  assert.ok(markdown.includes('Tổng cộng: 3 ghi chú'));
  assert.ok(markdown.includes('https://example.com/bai-viet'));
  const screenshot = await library.call('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  await writeFile(path.join(artifacts, 'library.png'), Buffer.from(screenshot.data, 'base64'));
  await library.call('Page.reload');
  await waitFor(() => library.evaluate("document.querySelectorAll('.note-card').length === 3"), 'notes after page reload');
  const popup = await openPage('popup.html', 400, 600);
  await waitFor(() => popup.evaluate("document.querySelector('#note-count').textContent === '3 ghi chú'"), 'popup state');
  await popup.evaluate("document.querySelector('#quick-note').open=true; document.querySelector('#quick-note-text').value='Ghi chú nhanh từ popup'; document.querySelector('#save-quick-note').click()");
  await waitFor(() => popup.evaluate("document.querySelector('#note-count').textContent === '4 ghi chú'"), 'popup quick save');
  assert.equal(await popup.evaluate("document.querySelector('#open-library').getBoundingClientRect().bottom <= innerHeight"), true, 'Library link stays visible in a 600px popup');
  const popupScreenshot = await popup.call('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  await writeFile(path.join(artifacts, 'popup.png'), Buffer.from(popupScreenshot.data, 'base64'));
  const options = await openPage('options.html');
  await waitFor(() => options.evaluate("!document.querySelector('#settings-fields').disabled"), 'options loaded');
  assert.equal(await options.evaluate("document.querySelector('#bot-token').type"), 'password');
  await options.evaluate("document.querySelector('#settings-form').requestSubmit()");
  await waitFor(() => options.evaluate("document.querySelector('#settings-status').textContent.includes('Đã lưu cài đặt')"), 'settings saved');
  await waitFor(() => library.evaluate("document.querySelectorAll('.note-card').length === 4"), 'live library update');
  await library.evaluate("document.querySelector('.note-menu').open=true; [...document.querySelectorAll('.note-card button')].find(b=>b.textContent==='Xóa ghi chú').click()");
  await waitFor(() => library.evaluate("document.querySelector('#delete-dialog').open"), 'delete confirmation');
  await library.evaluate("document.querySelector('#confirm-delete').click()");
  await waitFor(() => library.evaluate("document.querySelectorAll('.note-card').length === 3"), 'deleted note');

  const importedId = 'smoke-import-1';
  const importPath = path.join(artifacts, 'import-notes.json');
  await writeFile(importPath, JSON.stringify({ app: 'MindNote', version: 1,
    account: { token: 'THIS_MUST_NEVER_BE_IMPORTED' }, settings: { defaultDestination: 'telegram' },
    notes: [exported.notes[0], { id: importedId, text: 'Mang ghi chú cũ trở lại 🌱', title: 'Bản sao của tôi', tags: ['bản sao'], sync: { dirty: false, revision: 999 }, token: 'THIS_MUST_NEVER_BE_IMPORTED' }],
  }));
  const { root: documentRoot } = await library.call('DOM.getDocument');
  const { nodeId: importInput } = await library.call('DOM.querySelector', { nodeId: documentRoot.nodeId, selector: '#import-file' });
  await library.call('DOM.setFileInputFiles', { nodeId: importInput, files: [importPath] });
  await waitFor(() => library.evaluate("document.querySelector('#import-dialog').open"), 'import confirmation');
  assert.equal(await library.evaluate("document.querySelectorAll('.note-card').length"), 3, 'Preview must not import before consent');
  assert.ok((await library.evaluate("document.querySelector('#import-summary').textContent")).includes('2 ghi chú'));
  await library.evaluate("document.querySelector('#confirm-import').click()");
  await waitFor(() => library.evaluate("!document.querySelector('#import-dialog').open && document.querySelectorAll('.note-card').length === 4"), 'confirmed JSON import');
  const afterImport = await library.evaluate("chrome.runtime.sendMessage({type:'GET_STATE'})");
  assert.equal(afterImport.notes.find(note => note.id === importedId)?.text, 'Mang ghi chú cũ trở lại 🌱');
  assert.equal(afterImport.settings.defaultDestination, 'local');
  assert.equal(afterImport.account?.user ?? null, null);
  assert.equal(JSON.stringify(afterImport).includes('THIS_MUST_NEVER_BE_IMPORTED'), false);
  assert.equal(afterImport.notes.find(note => note.id === importedId)?.sync?.revision ?? 0, 0);

  if (accountService) {
    await waitFor(() => options.evaluate("!document.querySelector('#account-fields').disabled"), 'optional account form');
    const credentials = { email: `smoke-${Date.now()}@example.test`, password: 'Smoke-test-password-4829' };
    await options.evaluate(`document.querySelector('#auth-register-tab').click(); document.querySelector('#account-email').value=${JSON.stringify(credentials.email)}; document.querySelector('#account-password').value=${JSON.stringify(credentials.password)}; document.querySelector('#import-guest-notes').checked=false; document.querySelector('#account-form').requestSubmit()`);
    let accountPermissionGranted = false;
    try {
      await waitFor(async () => {
        accountPermissionGranted = await options.evaluate("chrome.permissions.contains({origins:['http://127.0.0.1/*']})");
        return accountPermissionGranted;
      }, 'optional host permission through the account submit gesture', 5000);
    } catch (error) {
      if (accountPermissionGranted) throw error;
      console.log('SKIP: account UI stage requires confirming the optional host permission prompt, which this headless browser did not grant. No permission was bypassed.');
    }
    if (accountPermissionGranted) {
      await waitFor(() => options.evaluate("!document.querySelector('#account-connected').hidden"), 'registered account');
      assert.equal(await options.evaluate("document.querySelector('#account-user-email').textContent"), credentials.email);
      const registered = await library.evaluate("chrome.runtime.sendMessage({type:'GET_STATE'})");
      assert.equal(registered.notes.length, 0, 'Guest notes are never uploaded without the checkbox');
      assert.equal(registered.account.guestNoteCount, 4);
      assert.equal(Object.hasOwn(registered.account, 'token'), false);
      assert.equal(await options.evaluate("document.querySelector('#account-password').value"), '');
      await waitFor(() => popup.evaluate("document.querySelector('#note-count').textContent === '0 ghi chú'"), 'account-scoped popup');
      await popup.evaluate("document.querySelector('#quick-note').open=true; document.querySelector('#quick-note-text').value='Ghi chú riêng trong tài khoản'; document.querySelector('#save-quick-note').click()");
      await waitFor(() => popup.evaluate("document.querySelector('#note-count').textContent === '1 ghi chú'"), 'account note save');
      await waitFor(() => options.evaluate("!document.querySelector('#sync-now').disabled"), 'sync button');
      await options.evaluate("document.querySelector('#sync-now').click()");
      await waitFor(async () => {
        const state = await library.evaluate("chrome.runtime.sendMessage({type:'GET_STATE'})");
        return state.account.syncStatus === 'idle' && state.account.lastSyncedAt && !state.account.pendingCount;
      }, 'confirmed account synchronization');
      const accountScreenshot = await options.call('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
      await writeFile(path.join(artifacts, 'account.png'), Buffer.from(accountScreenshot.data, 'base64'));
      await options.evaluate("document.querySelector('#account-logout').click()");
      await waitFor(() => library.evaluate("document.querySelectorAll('.note-card').length === 4"), 'guest library after logout');
      const loggedOut = await library.evaluate("chrome.runtime.sendMessage({type:'GET_STATE'})");
      assert.equal(loggedOut.account.user, null);
      assert.ok(!loggedOut.notes.some(note => note.text === 'Ghi chú riêng trong tài khoản'));
      await waitFor(() => options.evaluate("!document.querySelector('#account-fields').disabled && document.querySelector('#account-connected').hidden"), 'login after logout');
      await options.evaluate(`document.querySelector('#auth-login-tab').click(); document.querySelector('#account-email').value=${JSON.stringify(credentials.email)}; document.querySelector('#account-password').value=${JSON.stringify(credentials.password)}; document.querySelector('#account-form').requestSubmit()`);
      await waitFor(() => options.evaluate("!document.querySelector('#account-connected').hidden"), 'existing account login');
      await waitFor(() => library.evaluate("document.querySelectorAll('.note-card').length === 1"), 'private account cache after login');
      assert.equal((await library.evaluate("chrome.runtime.sendMessage({type:'GET_STATE'})")).account.guestNoteCount, 4);
      await options.evaluate("document.querySelector('#account-logout').click()");
      await waitFor(() => library.evaluate("document.querySelectorAll('.note-card').length === 4"), 'guest notes restored again');
      console.log('PASS: real account registration/login/logout, explicit guest-note consent, account note synchronization, isolated guest/account libraries.');
    }
  }
  for (const page of pages) assert.deepEqual(page.errors, []);
  if (fixtureEnabled) await assertOptionalProductionAccess();
  console.log('PASS: guest mode without login, save, safe rendering, Vietnamese search, edit, review/filter, JSON/Markdown export, confirmed JSON import with deduplication, live updates, persistence, popup quick notes, settings, delete confirmation.');
  console.log(`Screenshots: ${artifacts}`);
} catch (error) {
  await writeFile(path.join(artifacts, 'browser.log'), browserLog);
  for (const [index, page] of pages.entries()) {
    try { await writeFile(path.join(artifacts, `page-${index}.html`), await page.evaluate('document.documentElement.outerHTML')); } catch {}
  }
  console.error(`Browser diagnostics: ${path.join(artifacts, 'browser.log')}`);
  throw error;
} finally {
  if (browserCdp) { try { await browserCdp.call('Browser.close'); } catch {} browserCdp.close(); }
  for (const page of pages) page.close();
  browser.kill();
  if (accountService) await accountService.close();
}
