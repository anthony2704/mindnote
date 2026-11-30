// Real page integration in an isolated Edge profile. The only test host is loopback.
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdir, readFile, writeFile, copyFile, access } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { StringDecoder } from 'node:string_decoder';

const root = fileURLToPath(new URL('../', import.meta.url));
const artifacts = path.join(root, '.tmp', `reload-regression-${Date.now()}-${process.pid}`);
const profile = path.join(artifacts, 'profile');
const fixture = path.join(artifacts, 'extension');
await mkdir(profile, { recursive: true }); await mkdir(fixture, { recursive: true });
const productionManifest = JSON.parse(await readFile(path.join(root, 'manifest.json'), 'utf8'));
assert.ok(!productionManifest.host_permissions?.length, 'Production site access remains optional');
assert.ok(productionManifest.optional_host_permissions.some(origin => origin === 'http://*/*' || origin === '<all_urls>'));
const runtimeFiles = [
  'background.js', 'config.js', 'styles.css',
  'popup.html', 'popup.css', 'popup.js', 'library.html', 'library.css', 'library.js',
  'options.html', 'options.css', 'options.js',
  'lib/model.js', 'lib/sync.js', 'lib/account-client.js', 'lib/telegram.js', 'lib/rich-content.js', 'lib/page-tools.js',
  'content/main.js', 'content/loader.js', 'content/capture.js', 'content/anchor.js', 'content/panel.css',
  'icons/icon16.png', 'icons/icon32.png', 'icons/icon48.png', 'icons/icon128.png',
];
for (const filename of runtimeFiles) {
  const destination = path.join(fixture, filename);
  await mkdir(path.dirname(destination), { recursive: true });
  await copyFile(path.join(root, filename), destination);
}
await writeFile(path.join(fixture, 'manifest.json'), JSON.stringify({ ...productionManifest,
  host_permissions: ['http://127.0.0.1/*'],
  optional_host_permissions: productionManifest.optional_host_permissions.filter(origin => origin !== 'http://127.0.0.1/*'),
}, null, 2));
console.log('Using an isolated runtime fixture with loopback host access; production site permissions stay optional.');

let sourceChanged = false;
const codeText = 'function remember(value) {\n  return `<strong>${value}</strong>`;\n}\n';
function fixtureHtml() {
  const paragraph = sourceChanged
    ? 'Nội dung nguồn đã được thay đổi hoàn toàn để kiểm tra việc tìm lại.'
    : 'Mỗi ngày, hãy giữ lại một điều đáng nhớ và dành thời gian đọc lại để biến ý tưởng thành hành động.';
  return `<!doctype html><html lang="vi"><head><meta charset="utf-8"><title>Bài đọc thử MindNote</title><style>
  body{margin:0;background:#faf9f4;color:#243e30;font:17px/1.9 system-ui,sans-serif}article{max-width:790px;margin:75px auto;padding:30px 45px;background:white;border:1px solid #e2e7d9;border-radius:16px}h1{font-size:36px;line-height:1.3}h2{font-size:22px}pre{padding:20px;background:#f0f3eb;overflow:auto}table{border-collapse:collapse;width:100%}td,th{padding:9px;border:1px solid #dce3d4;text-align:left}.space{height:350px}</style></head><body><article>
  <p>GÓC ĐỌC CÁ NHÂN</p><h1>Giữ lại điều đáng nhớ.</h1><p id="passage">${paragraph}</p>
  <section id="rich"><h2>Một kế hoạch nhỏ</h2><p>Thử <strong>đọc chủ động</strong> và viết <em>nhận xét của riêng bạn</em>.</p><ul><li>Chọn điều có ích.</li><li>Đọc lại vào đúng lúc.</li></ul><pre><code class="language-js">function remember(value) {
  return \`&lt;strong&gt;\${value}&lt;/strong&gt;\`;
}
</code></pre><table><thead><tr><th>Thói quen</th><th>Thời gian</th></tr></thead><tbody><tr><td>Đọc lại</td><td>5 phút</td></tr></tbody></table></section>
  <p><a href="https://example.com/">Một đường dẫn an toàn</a></p><div class="space"></div><label>Mật khẩu thử <input id="secret" type="password" value="not-for-capture"></label></article></body></html>`;
}
const sourceServer = createServer((request, response) => {
  if (request.url?.startsWith('/favicon')) { response.writeHead(204); response.end(); return; }
  response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Security-Policy': "default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; require-trusted-types-for 'script'" }); response.end(fixtureHtml());
});
await new Promise((resolve, reject) => { sourceServer.once('error', reject); sourceServer.listen(0, '127.0.0.1', resolve); });
const sourceBase = `http://127.0.0.1:${sourceServer.address().port}`;
const sourceUrl = `${sourceBase}/article`;

class CDP {
  constructor(url) {
    this.next = 1; this.pending = new Map(); this.errors = []; this.contexts = new Map();
    this.ws = new WebSocket(url);
    this.opened = new Promise((resolve, reject) => { this.ws.addEventListener('open', resolve, { once: true }); this.ws.addEventListener('error', reject, { once: true }); });
    this.ws.addEventListener('message', event => {
      const data = JSON.parse(event.data);
      if (data.id) {
        const item = this.pending.get(data.id); if (!item) return;
        this.pending.delete(data.id); clearTimeout(item.timer);
        data.error ? item.reject(new Error(data.error.message)) : item.resolve(data.result);
      } else if (data.method === 'Runtime.exceptionThrown') this.errors.push(data.params.exceptionDetails.exception?.description || data.params.exceptionDetails.text);
      else if (data.method === 'Runtime.consoleAPICalled' && data.params.type === 'error') this.errors.push(data.params.args.map(arg => arg.value || arg.description || '').join(' '));
      else if (data.method === 'Runtime.executionContextCreated') this.contexts.set(data.params.context.id, data.params.context);
      else if (data.method === 'Runtime.executionContextDestroyed') this.contexts.delete(data.params.executionContextId);
      else if (data.method === 'Runtime.executionContextsCleared') this.contexts.clear();
    });
  }
  async call(method, params = {}) {
    await this.opened; const id = this.next++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`CDP timeout: ${method}`)); }, 20000);
      this.pending.set(id, { resolve, reject, timer }); this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async evaluate(expression, contextId = undefined) {
    const result = await this.call('Runtime.evaluate', { expression, contextId, awaitPromise: true, returnByValue: true, userGesture: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    return result.result.value;
  }
  async shadow(functionDeclaration, ...args) {
    const { root: tree } = await this.call('DOM.getDocument', { depth: -1, pierce: true });
    function find(node) {
      const attrs = node.attributes || [];
      const offset = attrs.indexOf('data-mindnote-root');
      if (node.nodeName === 'DIV' && offset >= 0 && attrs[offset + 1] === '' && node.shadowRoots?.length) return node.shadowRoots[0];
      for (const child of [...(node.children || []), ...(node.shadowRoots || []), ...(node.contentDocument ? [node.contentDocument] : [])]) { const found = find(child); if (found) return found; }
      return null;
    }
    const shadow = find(tree); if (!shadow) throw new Error('MindNote closed shadow root is not mounted');
    const { object } = await this.call('DOM.resolveNode', { backendNodeId: shadow.backendNodeId });
    try {
      const result = await this.call('Runtime.callFunctionOn', { objectId: object.objectId, functionDeclaration,
        arguments: args.map(value => ({ value })), awaitPromise: true, returnByValue: true, userGesture: true });
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
      return result.result.value;
    } finally { await this.call('Runtime.releaseObject', { objectId: object.objectId }); }
  }
  async clickShadow(selector) {
    const rect = await this.shadow('function(selector) { const r=this.querySelector(selector).getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2}; }', selector);
    await this.call('Input.dispatchMouseEvent', { type: 'mouseMoved', ...rect });
    await this.call('Input.dispatchMouseEvent', { type: 'mousePressed', ...rect, button: 'left', clickCount: 1 });
    await this.call('Input.dispatchMouseEvent', { type: 'mouseReleased', ...rect, button: 'left', clickCount: 1 });
  }
  close() { this.ws.close(); }
}
async function waitFor(operation, label, timeout = 15000) {
  const end = Date.now() + timeout; let lastError;
  while (Date.now() < end) {
    try { const value = await operation(); if (value) return value; } catch (error) { lastError = error; }
    await delay(100);
  }
  throw new Error(`Timed out waiting for ${label}${lastError ? ': ' + lastError.message : ''}`);
}
const candidates = [process.env.MINDNOTE_BROWSER, 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'].filter(Boolean);
let executable;
for (const candidate of candidates) { try { await access(candidate); executable = candidate; break; } catch {} }
if (!executable) throw new Error('Set MINDNOTE_BROWSER to an extension-capable Chromium executable.');
const pipeMode = /[\\/]chrome\.exe$/i.test(executable);
class PipeCDP {
  constructor(readable, writable) {
    this.next = 1; this.pending = new Map(); this.buffer = ''; this.writable = writable;
    const decoder = new StringDecoder('utf8');
    readable.on('data', chunk => {
      this.buffer += decoder.write(chunk);
      let boundary;
      while ((boundary = this.buffer.indexOf('\0')) !== -1) {
        const message = this.buffer.slice(0, boundary); this.buffer = this.buffer.slice(boundary + 1);
        if (!message) continue;
        const data = JSON.parse(message), item = this.pending.get(data.id);
        if (item) { this.pending.delete(data.id); clearTimeout(item.timer); data.error ? item.reject(new Error(data.error.message)) : item.resolve(data.result); }
      }
    });
  }
  call(method, params = {}) {
    const id = this.next++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`Pipe CDP timeout: ${method}`)); }, 15000);
      this.pending.set(id, { resolve, reject, timer });
      this.writable.write(JSON.stringify({ id, method, params }) + '\0');
    });
  }
}
const browser = spawn(executable, [
  '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
  ...(process.env.MINDNOTE_NO_SANDBOX === '1' ? ['--no-sandbox', '--disable-gpu-sandbox', '--in-process-gpu'] : []),
  '--remote-debugging-port=0', '--remote-allow-origins=*', `--user-data-dir=${profile}`,
  ...(pipeMode ? ['--remote-debugging-pipe', '--enable-unsafe-extension-debugging'] : [`--disable-extensions-except=${fixture}`, `--load-extension=${fixture}`]), 'about:blank',
], { windowsHide: true, stdio: pipeMode ? ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'] : ['ignore', 'ignore', 'pipe'] });
const pipeCdp = pipeMode ? new PipeCDP(browser.stdio[4], browser.stdio[3]) : null;
let browserLog = ''; browser.stderr.on('data', chunk => { browserLog = (browserLog + chunk.toString()).slice(-15000); });
let browserCdp;
const pages = [];
try {
  if (pipeCdp) {
    const chromeVersion = await pipeCdp.call('Browser.getVersion');
    const extension = await pipeCdp.call('Extensions.loadUnpacked', { path: fixture });
    console.log(`Loaded isolated fixture ${extension.id} in ${chromeVersion.product} through the official pipe debugging API.`);
  }
  const port = await waitFor(async () => Number((await readFile(path.join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]), 'browser debugging port');
  const base = `http://127.0.0.1:${port}`;
  const targets = async () => (await (await fetch(`${base}/json/list`, { signal: AbortSignal.timeout(3000) })).json());
  const version = await (await fetch(`${base}/json/version`, { signal: AbortSignal.timeout(3000) })).json();
  browserCdp = new CDP(version.webSocketDebuggerUrl); await browserCdp.opened;
  const worker = await waitFor(async () => {
    for (const candidate of (await targets()).filter(target => target.type === 'service_worker' && target.url.endsWith('/background.js'))) {
      const cdp = new CDP(candidate.webSocketDebuggerUrl);
      try { if ((await cdp.evaluate('chrome.runtime.getManifest().name')).startsWith('MindNote')) return candidate; }
      finally { cdp.close(); }
    }
    return null;
  }, 'MindNote worker');
  const workerUrl = new URL(worker.url), extensionId = workerUrl.host;
  const extensionOrigin = `${workerUrl.protocol}//${extensionId}`;
  async function attach(targetId) {
    const target = await waitFor(async () => (await targets()).find(item => item.id === targetId), 'page target');
    const page = new CDP(target.webSocketDebuggerUrl); pages.push(page); page.targetId = targetId;
    await page.call('Runtime.enable'); await page.call('Page.enable');
    await page.call('Emulation.setDeviceMetricsOverride', { width: 1400, height: 1000, deviceScaleFactor: 1, mobile: false });
    await waitFor(() => page.evaluate("document.readyState === 'complete'"), 'page load'); return page;
  }
  async function open(url) { const { targetId } = await browserCdp.call('Target.createTarget', { url }); return attach(targetId); }
  const library = await open(`${extensionOrigin}/library.html`);
  const page = await open(sourceUrl);
  await delay(300);
  assert.equal(await page.evaluate("document.querySelector('div[data-mindnote-root=\"\"]') === null"), true, 'No page tools before opting into a site');
  const tab = await library.evaluate(`chrome.tabs.query({}).then(tabs=>tabs.find(tab=>tab.url===${JSON.stringify(sourceUrl)}))`);
  assert.ok(tab?.id);
  const oneOff = await library.evaluate("chrome.runtime.sendMessage({type:'OPEN_PAGE_SIDEBAR'})");
  assert.equal(oneOff.ok, true, oneOff.error);
  assert.equal(await page.shadow("function(){return !this.querySelector('#mindnote-sidebar').hidden;}"), true);
  await page.call('Page.reload');
  await waitFor(() => page.evaluate("document.readyState === 'complete'"), 'one-off reload');
  await waitFor(() => page.evaluate("Boolean(document.querySelector('div[data-mindnote-root=\"\"]'))"), 'sidebar tools after first reload');
  await waitFor(() => page.shadow("function(){return !this.querySelector('#mindnote-sidebar').hidden;}"), 'open sidebar restored after first reload');
  console.log('PASS: opening the sidebar with granted site access survives reload.');
  await page.clickShadow('#mindnote-close');
  const enabled = await library.evaluate(`chrome.runtime.sendMessage({type:'SET_PAGE_TOOLS',tabId:${tab.id},enabled:true})`);
  assert.equal(enabled.ok, true, enabled.error); assert.equal(enabled.pageAccess.enabled, true);
  await waitFor(() => page.evaluate("Boolean(document.querySelector('div[data-mindnote-root=\"\"]'))"), 'page tools mounted');
  assert.equal(await page.evaluate("document.querySelector('div[data-mindnote-root=\"\"]').shadowRoot"), null, 'Host page cannot read private note UI');

  async function select(selector) {
    await page.evaluate(`(()=>{document.activeElement?.blur(); const range=document.createRange(); range.selectNodeContents(document.querySelector(${JSON.stringify(selector)})); const selection=window.getSelection();selection.removeAllRanges();selection.addRange(range);document.dispatchEvent(new MouseEvent('mouseup',{bubbles:true}));})()`);
    await waitFor(() => page.shadow("function(){ return !this.querySelector('#mindnote-toolbar').hidden && !this.querySelector('#mindnote-save').disabled; }"), 'floating save button');
  }
  await select('#passage');
  await page.clickShadow('#mindnote-save');
  let state = await waitFor(async () => { const result = await library.evaluate("chrome.runtime.sendMessage({type:'GET_STATE'})"); return result.notes.length === 1 && result; }, 'saved selection');
  const passageNote = state.notes[0];
  assert.ok(passageNote.text.includes('Mỗi ngày')); assert.ok(passageNote.anchor.exact.includes('Mỗi ngày')); assert.equal(passageNote.url, sourceUrl);
  assert.equal(passageNote.content.version, 1);
  await page.clickShadow('#mindnote-toggle');
  await waitFor(() => page.shadow("function(){return !this.querySelector('#mindnote-sidebar').hidden && this.querySelectorAll('[data-note-id]').length===1;}"), 'sidebar note');
  await page.clickShadow('#mindnote-close');
  await select('#rich');
  await page.clickShadow('#mindnote-save');
  state = await waitFor(async () => { const result = await library.evaluate("chrome.runtime.sendMessage({type:'GET_STATE'})"); return result.notes.length === 2 && result; }, 'saved rich selection');
  const richNote = state.notes.find(note => note.id !== passageNote.id);
  const allTypes = [];
  function visit(nodes) { for (const node of nodes) { allTypes.push(node.type); if (node.children) visit(node.children); } }
  visit(richNote.content.nodes);
  for (const type of ['ul', 'li', 'pre', 'code', 'table', 'tr', 'td', 'strong', 'em']) assert.ok(allTypes.includes(type), `Captured rich type ${type}`);
  await page.clickShadow('#mindnote-toggle');
  await waitFor(() => page.shadow("function(){return this.querySelectorAll('[data-note-id]').length===2;}"), 'rich sidebar');
  assert.equal(await page.shadow("function(){return Boolean(this.querySelector('pre code')&&this.querySelector('table')&&this.querySelector('ul'));}"), true);
  assert.equal(await page.shadow("function(){return this.querySelectorAll('script,img,iframe').length;}"), 0, 'Rich content has no active HTML nodes');
  assert.equal(await page.shadow("function(){return this.querySelector('pre').textContent;}"), codeText);
  const contentContextId = await waitFor(async () => {
    for (const context of page.contexts.values()) {
      if (context.auxData?.isDefault) continue;
      try { if (await page.evaluate('globalThis.chrome?.runtime?.id', context.id) === extensionId) return context.id; } catch {}
    }
    return null;
  }, 'extension isolated world');
  const privateState = await page.evaluate("chrome.runtime.sendMessage({type:'GET_STATE'})", contentContextId);
  assert.equal(privateState.ok, false, 'A page content context cannot read extension settings or tokens');
  assert.equal(Object.hasOwn(privateState, 'settings'), false);
  assert.equal((await page.evaluate("chrome.runtime.sendMessage({type:'ACCOUNT_LOGOUT'})", contentContextId)).ok, false, 'A page content context cannot perform account operations');
  const pageState = await page.evaluate("chrome.runtime.sendMessage({type:'PAGE_GET_STATE'})", contentContextId);
  assert.equal(pageState.ok, true);
  assert.equal(pageState.notes.length, 2);
  assert.ok(pageState.notes.every(note => note.url === sourceUrl));
  assert.equal(Object.hasOwn(pageState, 'settings'), false);
  assert.equal(Object.hasOwn(pageState.account, 'token'), false);
  await page.evaluate("Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async text=>{globalThis.__mindnoteSmokeCopied=text;}}});", contentContextId);
  await page.clickShadow('.mindnote-copy-code');
  await waitFor(async () => (await page.evaluate('globalThis.__mindnoteSmokeCopied', contentContextId)) === codeText, 'safe code copy');
  await page.evaluate('window.getSelection().removeAllRanges()');
  await page.shadow("function(){ this.querySelector('.expand-button')?.click(); }");
  assert.ok((await page.shadow("function(){return getComputedStyle(this.querySelector('#mindnote-sidebar')).fontFamily;}" )).includes('Segoe UI'));
  const screenshot = await page.call('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  await writeFile(path.join(artifacts, 'sidebar.png'), Buffer.from(screenshot.data, 'base64'));
  await page.call('Page.reload');
  await waitFor(() => page.evaluate("Boolean(document.querySelector('div[data-mindnote-root=\"\"]'))"), 'registered tools after reload');
  await waitFor(() => page.evaluate("CSS.highlights.size >= 2"), 'restored highlights after reload');
  await waitFor(() => page.shadow("function(){return !this.querySelector('#mindnote-sidebar').hidden;}"), 'open sidebar restored after later reload');
  await page.clickShadow('#mindnote-close');
  await page.call('Page.reload');
  await waitFor(() => page.evaluate("Boolean(document.querySelector('div[data-mindnote-root=\"\"]'))"), 'tools after closed-sidebar reload');
  await waitFor(() => page.shadow("function(){return this.querySelector('#mindnote-sidebar').hidden;}"), 'closed sidebar stays closed after reload');
  console.log('PASS: strict-CSP reload restores highlights, preserves open/closed sidebar choice and keeps the edge button.');
  const beforeOpen = new Set((await targets()).map(target => target.id));
  const opened = await library.evaluate(`chrome.runtime.sendMessage({type:'OPEN_NOTE_SOURCE',id:${JSON.stringify(passageNote.id)},expectedAccountId:null})`);
  assert.equal(opened.ok, true, opened.error); assert.equal(opened.mode, 'located'); assert.equal(opened.status, 'found');
  const sourceTarget = await waitFor(async () => (await targets()).find(target => target.type === 'page' && target.url === sourceUrl && !beforeOpen.has(target.id)), 'reopened source target');
  const reopened = await attach(sourceTarget.id);
  assert.equal(await reopened.shadow("function(){return !this.querySelector('#mindnote-sidebar').hidden;}"), true);
  sourceChanged = true;
  const beforeMissing = new Set((await targets()).map(target => target.id));
  const missing = await library.evaluate(`chrome.runtime.sendMessage({type:'OPEN_NOTE_SOURCE',id:${JSON.stringify(passageNote.id)},expectedAccountId:null})`);
  assert.equal(missing.ok, true, missing.error); assert.equal(missing.status, 'not_found');
  const missingTarget = await waitFor(async () => (await targets()).find(target => target.type === 'page' && target.url === sourceUrl && !beforeMissing.has(target.id)), 'changed source target');
  const changedPage = await attach(missingTarget.id);
  assert.ok((await changedPage.shadow("function(){return this.querySelector('.source-warning')?.textContent || '';}" )).includes('Chưa tìm thấy'));
  await library.evaluate(`chrome.tabs.update(${tab.id},{active:true})`);
  await page.evaluate("document.querySelector('div[data-mindnote-root=\"\"]').remove()");
  await waitFor(() => page.evaluate("Boolean(document.querySelector('div[data-mindnote-root=\"\"]'))"), 'tools automatically reattached after host DOM removal');
  const reopenAfterRemoval = await library.evaluate("chrome.runtime.sendMessage({type:'OPEN_PAGE_SIDEBAR'})");
  assert.equal(reopenAfterRemoval.ok, true);
  await waitFor(() => page.evaluate("Boolean(document.querySelector('div[data-mindnote-root=\"\"]'))"), 'tools reattached after host DOM removal');
  await waitFor(() => page.shadow("function(){return !this.querySelector('#mindnote-sidebar').hidden;}"), 'sidebar open after host DOM removal');
  console.log('PASS: tools reattach after the page removes their host DOM node.');
  const disabled = await library.evaluate(`chrome.runtime.sendMessage({type:'SET_PAGE_TOOLS',tabId:${tab.id},enabled:false})`);
  assert.equal(disabled.ok, true, disabled.error); assert.equal(disabled.pageAccess.enabled, false);
  await waitFor(() => page.evaluate("!document.querySelector('div[data-mindnote-root=\"\"]')"), 'tools removed when disabled');
  await page.call('Page.reload'); await delay(500);
  assert.equal(await page.evaluate("Boolean(document.querySelector('div[data-mindnote-root=\"\"]'))"), false, 'Disabled sites do not inject on reload');
  for (const page of pages) assert.deepEqual(page.errors, [], 'No page or extension JS errors');
  console.log(`PASS in ${version.Browser}: site opt-in, closed sidebar privacy, floating save, rich lists/table/code, safe code copy, reload highlight restore, exact source return, changed-source warning, disable and no reinjection.`);
  console.log(`Artifacts: ${artifacts}`);
} catch (error) {
  await writeFile(path.join(artifacts, 'browser.log'), browserLog);
  for (const [index, page] of pages.entries()) { try { await writeFile(path.join(artifacts, `page-${index}.html`), await page.evaluate('document.documentElement.outerHTML')); } catch {} }
  console.error(`Page tools diagnostics: ${artifacts}`); throw error;
} finally {
  if (browserCdp) { try { await browserCdp.call('Browser.close'); } catch {} browserCdp.close(); }
  for (const page of pages) page.close(); browser.kill();
  await new Promise(resolve => sourceServer.close(resolve));
}
