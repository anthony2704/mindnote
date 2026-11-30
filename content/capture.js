import { buildAnchor, normalizeAnchorText } from './anchor.js';

const MAX_TEXT = 100_000;
const MAX_NODES = 2000;
const MAX_DEPTH = 20;
const MAX_RICH_BYTES = 512 * 1024;
const TAGS = new Set('p h1 h2 h3 h4 h5 h6 blockquote ul ol li pre code table thead tbody tfoot tr th td strong em b i u s del a br hr'.split(' '));
const SKIP = 'script,style,noscript,template,form,input,textarea,select,option,button,iframe,object,embed,svg,canvas,[hidden],[aria-hidden="true"],[data-mindnote-root],[contenteditable]:not([contenteditable="false"])';

function sourceUrl(value, base = undefined) {
  try {
    const url = new URL(value, base);
    if (!['http:', 'https:'].includes(url.protocol)) return '';
    url.username = ''; url.password = '';
    return url.href;
  } catch { return ''; }
}

function metadata(doc, text = '') {
  return { text, title: doc.title || '', url: sourceUrl(doc.location?.href || '') };
}

function editableSelection(doc) {
  let active = doc.activeElement;
  while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
  if (!active) return null;
  const tag = active.tagName?.toLowerCase();
  if (tag !== 'input' && tag !== 'textarea') return active.isContentEditable ? { text: '', forbidden: true } : null;
  if (tag === 'input' && active.type === 'password') return { text: '', forbidden: true };
  if (typeof active.selectionStart !== 'number' || typeof active.selectionEnd !== 'number') return { text: '' };
  return { text: active.value.slice(active.selectionStart, active.selectionEnd) };
}

function richFragment(range, doc) {
  let count = 0, characters = 0;
  const visibility = new WeakMap();
  function hidden(node) {
    if (visibility.has(node)) return visibility.get(node);
    let result = node.matches(SKIP);
    if (!result) {
      try {
        const style = doc.defaultView?.getComputedStyle(node);
        result = style?.display === 'none' || style?.visibility === 'hidden' || style?.visibility === 'collapse';
      } catch {}
    }
    visibility.set(node, result); return result;
  }
  function visit(node, depth = 0) {
    if (++count > MAX_NODES || depth > MAX_DEPTH) throw new RangeError('complex_selection');
    if (!range.intersectsNode(node)) return [];
    if (node.nodeType === 3) {
      const start = range.startContainer === node ? range.startOffset : 0;
      const end = range.endContainer === node ? range.endOffset : node.data.length;
      const text = node.data.slice(start, end);
      characters += text.length;
      if (characters > MAX_TEXT) throw new RangeError('large_selection');
      return text ? [{ type: 'text', text }] : [];
    }
    if (node.nodeType !== 1 && node.nodeType !== 9 && node.nodeType !== 11) return [];
    if (node.nodeType === 1 && hidden(node)) return [];
    const children = [];
    for (const child of node.childNodes) children.push(...visit(child, depth + 1));
    const type = node.nodeType === 1 ? node.tagName.toLowerCase() : '';
    if (!TAGS.has(type)) return children;
    const result = { type, children };
    if (type === 'a') {
      const href = sourceUrl(node.getAttribute('href') || '', doc.baseURI);
      if (href) result.href = href;
    }
    if (type === 'ol' && /^\d{1,6}$/.test(node.getAttribute('start') || '')) result.start = Number(node.getAttribute('start'));
    if (type === 'code' || type === 'pre') {
      const match = (node.getAttribute('class') || '').match(/(?:^|\s)(?:language|lang)-([A-Za-z0-9_+-]{1,40})(?:\s|$)/);
      if (match) result.language = match[1];
    }
    return [result];
  }
  // Visit only nodes intersecting the selected range, clipping boundary text
  // nodes. Reading the original node's computed visibility avoids saving text
  // hidden by CSS that a detached clone would accidentally expose.
  let nodes = visit(range.commonAncestorContainer);
  const ancestor = range.commonAncestorContainer.parentElement;
  const wrappers = [];
  for (let element = ancestor; element && element !== doc.body && wrappers.length < MAX_DEPTH; element = element.parentElement) {
    const type = element.tagName.toLowerCase();
    if (TAGS.has(type)) {
      const wrapper = { type, children: [] };
      if (type === 'a') { const href = sourceUrl(element.href); if (href) wrapper.href = href; }
      if (type === 'ol' && Number.isInteger(element.start) && element.start > 0) wrapper.start = element.start;
      if (type === 'code' || type === 'pre') {
        const match = (element.className || '').match(/(?:^|\s)(?:language|lang)-([A-Za-z0-9_+-]{1,40})(?:\s|$)/);
        if (match) wrapper.language = match[1];
      }
      wrappers.push(wrapper);
    }
  }
  if (count + wrappers.length > MAX_NODES) throw new RangeError('complex_selection');
  if (!nodes.length || !characters) throw new RangeError('empty_selection');
  for (const wrapper of wrappers) { wrapper.children = nodes; nodes = [wrapper]; }
  const content = { version: 1, nodes };
  if (new TextEncoder().encode(JSON.stringify(content)).length > MAX_RICH_BYTES) throw new RangeError('complex_selection');
  return content;
}

export function captureSelection(doc = document, { fallbackText = '' } = {}) {
  const editable = editableSelection(doc);
  if (editable) return { ...metadata(doc, editable.forbidden ? '' : editable.text), ...(editable.forbidden ? { blocked: true } : {}) };
  const selection = doc.getSelection?.() || doc.defaultView?.getSelection?.();
  if (!selection?.rangeCount || selection.isCollapsed) return metadata(doc, String(fallbackText || ''));
  const range = selection.getRangeAt(0);
  const startElement = range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement;
  const endElement = range.endContainer.nodeType === 1 ? range.endContainer : range.endContainer.parentElement;
  if (startElement?.closest(SKIP) || endElement?.closest(SKIP)) return { ...metadata(doc), blocked: true };
  const selectedText = String(selection.toString() || '');
  if (fallbackText && normalizeAnchorText(selectedText) !== normalizeAnchorText(fallbackText)) return metadata(doc, String(fallbackText));
  const text = String(selectedText || fallbackText || '');
  const result = metadata(doc, text);
  if (!text.trim() || text.length > MAX_TEXT) return result;
  try { result.content = richFragment(range, doc); }
  catch { /* Preserve the complete plain selection if its DOM is too complex. */ }
  try { const anchor = buildAnchor(range, doc); if (anchor) result.anchor = anchor; }
  catch { /* A page that cannot be indexed is still a valid plain note source. */ }
  return result;
}
