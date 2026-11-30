// An isolated, synthetic DOM fixture. It does not load user accounts or websites.
import { createServer } from 'node:http';
import { readFile, mkdir, access } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import assert from 'node:assert/strict';

const root = fileURLToPath(new URL('../', import.meta.url));
const profile = path.join(root, '.tmp', `anchor-browser-${Date.now()}`);
await mkdir(profile, { recursive: true });
const tests = async () => {
  const { captureSelection } = await import('/content/capture.js');
  const { buildAnchor, findAnchor, createAnchorIndex, highlightAnchor, clearHighlights, normalizeAnchorText } = await import('/content/anchor.js');
  const results = [];
  function check(name, operation) {
    try { operation(); results.push({ name, passed: true }); }
    catch (error) { results.push({ name, passed: false, error: error.message }); }
  }
  function ok(value, label) { if (!value) throw new Error(label); }
  function equal(actual, expected, label) { if (actual !== expected) throw new Error(`${label}: ${JSON.stringify(actual)} !== ${JSON.stringify(expected)}`); }
  function select(start, startOffset = 0, end = start, endOffset = end.length) {
    document.activeElement?.blur();
    const range = document.createRange(); range.setStart(start, startOffset); range.setEnd(end, endOffset);
    const selection = getSelection(); selection.removeAllRanges(); selection.addRange(range); return range;
  }
  const first = document.querySelector('#first').firstChild;
  const second = document.querySelector('#second').firstChild;
  const quote = 'same useful quote';
  let saved;
  check('builds exact range offsets and restores the correct duplicate', () => {
    const offset = second.data.indexOf(quote);
    saved = buildAnchor(select(second, offset, second, offset + quote.length));
    equal(saved.exact, quote, 'Quote');
    const found = findAnchor(saved);
    equal(found.status, 'found', 'Match'); equal(found.range.startContainer, second, 'Correct text node');
    equal(found.range.toString(), quote, 'Restored text');
  });
  check('restores after content is inserted before the source', () => {
    const introduction = document.createElement('p'); introduction.textContent = 'New introduction moved all numeric offsets.';
    document.body.prepend(introduction);
    const found = findAnchor(saved); equal(found.status, 'found', 'Match after insertion'); equal(found.range.startContainer, second, 'Correct text node after insertion');
  });
  check('crosses inline elements and excludes extension, scripts and hidden fields', () => {
    const paragraph = document.querySelector('#inline');
    const range = select(paragraph.firstChild, 0, paragraph.lastChild, paragraph.lastChild.length);
    const anchor = buildAnchor(range);
    equal(findAnchor(anchor).status, 'found', 'Inline range');
    equal(normalizeAnchorText(findAnchor(anchor).range.toString()), normalizeAnchorText(range.toString()), 'Inline text');
    const index = createAnchorIndex();
    ok(!index.text.includes('SECRET-HIDDEN') && !index.text.includes('SECRET-FORM') && !index.text.includes('SECRET-UI') && !index.text.includes('SECRET-SCRIPT'), 'Excluded text entered anchor index');
  });
  check('prepared DOM indexes reject changed nodes instead of highlighting stale content', () => {
    const node = document.querySelector('#stale').firstChild;
    const anchor = buildAnchor(select(node)); const index = createAnchorIndex();
    node.data = 'changed while loading';
    equal(findAnchor(anchor, document, index).status, 'not_found', 'Reject stale node');
  });
  check('missing passages report source changes', () => {
    equal(findAnchor({ version: 1, exact: 'This passage was removed completely.' }).status, 'not_found', 'Missing source');
  });
  check('highlights do not wrap or rewrite original source elements', () => {
    const original = document.querySelector('#second').outerHTML;
    const found = highlightAnchor(saved, { id: 'browser-fixture', scroll: false });
    equal(found.status, 'found', 'Highlight'); equal(document.querySelector('#second').outerHTML, original, 'Original HTML unchanged');
    if (CSS.highlights && typeof Highlight === 'function') ok(CSS.highlights.has('mindnote-browser-fixture'), 'Highlight registry not populated');
    clearHighlights();
    if (CSS.highlights) ok(!CSS.highlights.has('mindnote-browser-fixture'), 'Owned highlight not cleared');
  });
  check('captures code indentation and language as structured pre/code', () => {
    const node = document.querySelector('pre code').firstChild; select(node);
    const captured = captureSelection();
    equal(captured.content.nodes[0].type, 'pre', 'Pre wrapper');
    equal(captured.content.nodes[0].children[0].type, 'code', 'Code wrapper');
    equal(captured.content.nodes[0].children[0].language, 'javascript', 'Language');
    equal(captured.content.nodes[0].children[0].children[0].text, node.data, 'Exact code whitespace');
  });
  check('keeps list and table wrappers when only their text is selected', () => {
    select(document.querySelector('li').firstChild);
    equal(captureSelection().content.nodes[0].type, 'ul', 'List wrapper');
    select(document.querySelector('td').firstChild);
    const content = captureSelection().content;
    equal(content.nodes[0].type, 'table', 'Table wrapper');
    ok(JSON.stringify(content).includes('"type":"td"'), 'Table cell missing');
  });
  check('keeps blockquote semantics around a paragraph and rejects unsafe links', () => {
    select(document.querySelector('blockquote p').firstChild);
    equal(captureSelection().content.nodes[0].type, 'blockquote', 'Quote wrapper');
    select(document.querySelector('#unsafe').firstChild);
    ok(!JSON.stringify(captureSelection().content).includes('javascript:'), 'Unsafe URL persisted');
  });
  check('CSS-hidden text is not serialized into a visible rich selection', () => {
    const element = document.querySelector('#css-hidden-source');
    select(element.firstChild, 0, element.lastChild, element.lastChild.length);
    const captured = captureSelection();
    ok(!JSON.stringify(captured.content).includes('SECRET-CSS'), 'Hidden CSS content leaked into rich capture');
  });
  check('context-menu fallback is not paired with an unrelated live selection', () => {
    select(first, 0, first, 5);
    const captured = captureSelection(document, { fallbackText: 'Different context-menu text' });
    equal(captured.text, 'Different context-menu text', 'Fallback wins'); equal(captured.anchor, undefined, 'No unrelated anchor'); equal(captured.content, undefined, 'No unrelated rich content');
  });
  check('passwords and editable content are not captured or rescued by fallback text', () => {
    const password = document.querySelector('#password'); password.focus(); password.select();
    const passwordCapture = captureSelection(document, { fallbackText: 'SECRET-PASSWORD' });
    equal(passwordCapture.text, '', 'Password'); equal(passwordCapture.blocked, true, 'Password refusal flag');
    password.blur();
    const edit = document.querySelector('[contenteditable=true]'); select(edit.firstChild);
    const draftCapture = captureSelection(); equal(draftCapture.text, '', 'Content editable'); equal(draftCapture.blocked, true, 'Draft refusal flag');
  });
  check('manual input selection stays plain and does not get a source anchor', () => {
    const input = document.querySelector('#manual'); input.focus(); input.setSelectionRange(0, input.value.length);
    const captured = captureSelection(); equal(captured.text, input.value, 'Input selection'); equal(captured.anchor, undefined, 'No input anchor');
    input.blur(); getSelection().removeAllRanges();
    equal(captureSelection(document, { fallbackText: 'Saved context-menu selection' }).text, 'Saved context-menu selection', 'Context menu fallback');
  });
  check('page indexing limits fail safely without truncating a selected note', () => {
    const large = document.createElement('p'); large.textContent = 'x'.repeat(2_000_001); document.body.append(large);
    equal(createAnchorIndex().status, 'unsupported', 'Large page');
    large.remove();
    const oversized = document.createElement('p'); oversized.textContent = 'z'.repeat(100_001); document.body.append(oversized);
    select(oversized.firstChild); const captured = captureSelection(); equal(captured.text.length, 100_001, 'Full oversized selection'); equal(captured.content, undefined, 'Oversized rich selection not accepted'); oversized.remove();
  });
  clearHighlights(); document.body.replaceChildren(document.createTextNode('Synthetic DOM checks complete.'));
  document.body.dataset.results = btoa(unescape(encodeURIComponent(JSON.stringify(results))));
};

const html = `<!doctype html><html><head><meta charset="utf-8"><title>MindNote anchor fixture</title><style>body{font:16px system-ui;padding:30px;line-height:1.6}pre{white-space:pre-wrap}</style></head><body>
<p id="first">First chapter says same useful quote before making the first point.</p>
<p id="second">Second chapter says same useful quote before making a different point.</p>
<p id="inline">Tiếng <strong>Việt</strong> &amp; emoji 🌱 <em>rất hay</em>.</p>
<p id="stale">unchanged old passage</p>
<pre><code class="language-javascript">const x = 1;\n  console.log(x);\n</code></pre>
<ul><li>List entry with useful text.</li></ul><table><tbody><tr><td>Cell content</td></tr></tbody></table>
<blockquote><p>Quoted paragraph</p></blockquote><p><a id="unsafe" href="javascript:alert(1)">Unsafe destination</a></p>
<p id="css-hidden-source">Visible before<span style="display:none">SECRET-CSS</span> visible after.</p>
<div hidden>SECRET-HIDDEN</div><form>SECRET-FORM<input id="password" type="password" value="SECRET-PASSWORD"><textarea id="manual">Manual field value</textarea></form>
<div data-mindnote-root>SECRET-UI</div><div contenteditable="true">Editable private draft</div>
<script>/* SECRET-SCRIPT */</script><script type="module">(${tests.toString()})();</script></body></html>`;
const server = createServer(async (request, response) => {
  if (request.url === '/') { response.writeHead(200, { 'Content-Type': 'text/html;charset=utf-8' }); response.end(html); return; }
  if (['/content/anchor.js', '/content/capture.js'].includes(request.url)) {
    response.writeHead(200, { 'Content-Type': 'text/javascript;charset=utf-8' }); response.end(await readFile(path.join(root, request.url.slice(1)))); return;
  }
  response.writeHead(404); response.end();
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const candidates = [process.env.MINDNOTE_BROWSER, 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'].filter(Boolean);
let executable;
for (const candidate of candidates) { try { await access(candidate); executable = candidate; break; } catch {} }
assert.ok(executable, 'No Chromium browser executable found');
try {
  const browser = spawn(executable, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    ...(process.env.MINDNOTE_NO_SANDBOX === '1' ? ['--no-sandbox', '--disable-gpu-sandbox', '--in-process-gpu'] : []),
    `--user-data-dir=${profile}`, '--dump-dom', '--virtual-time-budget=3000', `http://127.0.0.1:${server.address().port}/`], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '', errors = '';
  browser.stdout.on('data', data => output += data.toString()); browser.stderr.on('data', data => errors = (errors + data.toString()).slice(-4000));
  const timer = setTimeout(() => browser.kill(), 20000);
  const code = await new Promise((resolve, reject) => { browser.once('close', resolve); browser.once('error', reject); });
  clearTimeout(timer);
  const encoded = output.match(/data-results="([A-Za-z0-9+/=]+)"/)?.[1];
  assert.ok(encoded, `DOM checks did not complete (browser exit ${code}). ${errors}`);
  const results = JSON.parse(Buffer.from(encoded, 'base64').toString('utf8'));
  for (const result of results) console.log(`${result.passed ? 'PASS' : 'FAIL'} ${result.name}${result.error ? ': ' + result.error : ''}`);
  assert.ok(results.every(result => result.passed), 'Some anchor/capture browser checks failed');
  console.log(`Passed ${results.length} DOM capture and anchor checks.`);
} finally { await new Promise(resolve => server.close(resolve)); }
