// Stored content is a small allowlisted tree, never executable HTML.
const TAGS = new Set(['p','h1','h2','h3','h4','h5','h6','blockquote','ul','ol','li','pre','code','table','thead','tbody','tfoot','tr','th','td','strong','em','b','i','u','s','del','a','br','hr']);
const MAX_BYTES = 512 * 1024;
function invalid(message = 'Định dạng nội dung ghi chú chưa hợp lệ.') { throw new Error(message); }
function safeHref(value) {
  try { const url = new URL(value); if (!['http:','https:'].includes(url.protocol)) return ''; url.username = ''; url.password = ''; return url.href; }
  catch { return ''; }
}

export function normalizeRichContent(content) {
  if (content === undefined || content === null) return undefined;
  if (typeof content !== 'object' || content.version !== 1 || !Array.isArray(content.nodes)) invalid();
  let count = 0, chars = 0;
  function normalize(node, depth) {
    if (!node || typeof node !== 'object' || Array.isArray(node) || ++count > 2000 || depth > 20) invalid('Định dạng quá phức tạp. Hãy lưu đoạn ngắn hơn.');
    if (node.type === 'text') {
      if (typeof node.text !== 'string' || (chars += node.text.length) > 100_000) invalid('Nội dung định dạng quá dài.');
      return { type: 'text', text: node.text };
    }
    if (!TAGS.has(node.type) || node.children !== undefined && !Array.isArray(node.children)) invalid();
    const result = { type: node.type, children: (node.children || []).map(child => normalize(child, depth + 1)) };
    if (node.type === 'a' && typeof node.href === 'string' && node.href.length <= 8192) {
      const href = safeHref(node.href); if (href) result.href = href;
    }
    if (node.type === 'ol' && Number.isSafeInteger(node.start) && node.start >= 1 && node.start <= 1_000_000) result.start = node.start;
    if ((node.type === 'code' || node.type === 'pre') && typeof node.language === 'string' && /^[\w+.#-]{1,40}$/.test(node.language)) result.language = node.language;
    return result;
  }
  const result = { version: 1, nodes: content.nodes.map(node => normalize(node, 0)) };
  if (new TextEncoder().encode(JSON.stringify(result)).length > MAX_BYTES) invalid('Nội dung định dạng quá lớn. Hãy lưu đoạn ngắn hơn.');
  return result.nodes.length ? result : undefined;
}

export function normalizeAnchor(anchor) {
  if (anchor === undefined || anchor === null) return undefined;
  if (typeof anchor !== 'object' || anchor.version !== 1 || typeof anchor.exact !== 'string' || !anchor.exact.trim() || anchor.exact.length > 100_000 ||
    anchor.prefix !== undefined && (typeof anchor.prefix !== 'string' || anchor.prefix.length > 100) ||
    anchor.suffix !== undefined && (typeof anchor.suffix !== 'string' || anchor.suffix.length > 100)) invalid('Vị trí đoạn trích chưa hợp lệ.');
  const result = { version: 1, exact: anchor.exact, prefix: anchor.prefix || '', suffix: anchor.suffix || '' };
  if (Number.isSafeInteger(anchor.start) && Number.isSafeInteger(anchor.end) && anchor.start >= 0 && anchor.end >= anchor.start && anchor.end <= 2_000_000) {
    result.start = anchor.start; result.end = anchor.end;
  }
  return result;
}

function rawText(node) { return node.type === 'text' ? node.text : (node.children || []).map(rawText).join(''); }
async function copyCode(text, button) {
  try {
    const doc = button.ownerDocument;
    if (doc.defaultView.navigator.clipboard?.writeText) await doc.defaultView.navigator.clipboard.writeText(text);
    else {
      const field = doc.createElement('textarea'); field.value = text; field.setAttribute('readonly', '');
      field.style.cssText = 'position:fixed;opacity:0;pointer-events:none;'; button.parentNode.append(field); field.select();
      try { if (!doc.execCommand('copy')) throw new Error(); } finally { field.remove(); button.focus(); }
    }
    button.textContent = 'Đã sao chép';
  } catch { button.textContent = 'Chưa sao chép được'; }
  setTimeout(() => { if (button.isConnected) button.textContent = 'Sao chép code'; }, 2000);
}

export function renderRichContent(container, content, fallbackText = '') {
  const doc = container.ownerDocument;
  let safe;
  try { safe = normalizeRichContent(content); } catch { /* Old or damaged data remains readable as plain text. */ }
  container.replaceChildren();
  if (!safe) { container.textContent = fallbackText; return false; }
  function render(node) {
    if (node.type === 'text') return doc.createTextNode(node.text);
    const element = doc.createElement(node.type === 'a' && !node.href ? 'span' : node.type);
    if (node.href) { element.href = node.href; element.target = '_blank'; element.rel = 'noopener noreferrer'; }
    if (node.type === 'ol' && node.start) element.start = node.start;
    if (node.language) element.dataset.language = node.language;
    for (const child of node.children || []) element.append(render(child));
    if (node.type !== 'pre') return element;
    const wrapper = doc.createElement('div'); wrapper.className = 'mindnote-code-block';
    const button = doc.createElement('button'); button.type = 'button'; button.className = 'mindnote-copy-code';
    button.textContent = 'Sao chép code'; button.setAttribute('aria-label', 'Sao chép khối code');
    button.addEventListener('click', () => { void copyCode(rawText(node), button); });
    wrapper.append(button, element); return wrapper;
  }
  for (const node of safe.nodes) container.append(render(node));
  return true;
}

function escapeText(text) { return text.replace(/\\/g, '\\\\').replace(/[\[\]*_<>|]/g, '\\$&'); }
function fenceFor(text, minimum = 1) { let length = minimum; for (const match of text.matchAll(/`+/g)) length = Math.max(length, match[0].length + 1); return '`'.repeat(length); }
export function richContentToMarkdown(content, fallbackText = '') {
  let safe;
  try { safe = normalizeRichContent(content); } catch {}
  if (!safe) return fallbackText;
  function children(node, context = {}) { return (node.children || []).map(child => render(child, context)).join(''); }
  function render(node, context = {}) {
    if (node.type === 'text') return context.code ? node.text : escapeText(node.text);
    const body = () => children(node, context);
    switch (node.type) {
      case 'br': return context.table ? '<br>' : '  \n';
      case 'hr': return '\n\n---\n\n';
      case 'strong': case 'b': return '**' + body() + '**';
      case 'em': case 'i': return '*' + body() + '*';
      case 's': case 'del': return '~~' + body() + '~~';
      case 'a': return node.href ? `[${body()}](<${node.href.replace(/>/g, '%3E')}>)` : body();
      case 'code': {
        const text = context.table ? rawText(node).replace(/\|/g, '\\|') : rawText(node); const fence = fenceFor(text);
        return fence + (text.startsWith('`') ? ' ' : '') + text + (text.endsWith('`') ? ' ' : '') + fence;
      }
      case 'pre': {
        const text = rawText(node), fence = fenceFor(text, 3), language = node.language || node.children?.find(child => child.type === 'code')?.language || '';
        return '\n\n' + fence + language + '\n' + text + (text.endsWith('\n') ? '' : '\n') + fence + '\n\n';
      }
      case 'ul': case 'ol': {
        let number = node.start || 1;
        return '\n' + (node.children || []).filter(child => child.type === 'li').map(child => {
          const lines = children(child, context).trim().split('\n');
          const marker = node.type === 'ol' ? `${number++}. ` : '- ';
          return marker + lines.join('\n' + ' '.repeat(marker.length));
        }).join('\n') + '\n\n';
      }
      case 'blockquote': return '\n\n' + body().trim().split('\n').map(line => '> ' + line).join('\n') + '\n\n';
      case 'table': {
        const rows = [];
        function collect(current) {
          if (current.type === 'tr') rows.push((current.children || []).filter(cell => cell.type === 'td' || cell.type === 'th').map(cell => children(cell, { ...context, table: true }).trim().replace(/\n+/g, '<br>')));
          else for (const child of current.children || []) collect(child);
        }
        collect(node);
        if (!rows.length) return '';
        const columns = Math.max(...rows.map(row => row.length));
        const line = row => '| ' + Array.from({ length: columns }, (_, index) => row[index] || '').join(' | ') + ' |';
        return '\n\n' + [line(rows[0]), line(Array(columns).fill('---')), ...rows.slice(1).map(line)].join('\n') + '\n\n';
      }
      case 'p': return body() + (context.table ? '<br>' : '\n\n');
      default: return /^h[1-6]$/.test(node.type) ? '#'.repeat(Number(node.type[1])) + ' ' + body() + '\n\n' : body();
    }
  }
  return safe.nodes.map(node => render(node)).join('').trim();
}
