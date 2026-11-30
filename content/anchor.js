const MAX_PAGE_CHARACTERS = 2_000_000;
const MAX_PAGE_NODES = 50_000;
const MAX_EXACT_LENGTH = 100_000;
const CONTEXT_LENGTH = 100;
const MAX_MATCHES = 200;
const EXCLUDED = 'script,style,noscript,template,form,input,textarea,select,option,[hidden],[aria-hidden="true"],[data-mindnote-root],[contenteditable]:not([contenteditable="false"])';
const SPACE = /[\s\u200b\ufeff]/;
const states = new WeakMap();

export function normalizeAnchorText(value) {
  return String(value ?? '').replace(/[\s\u200b\ufeff]+/g, ' ').trim();
}

function matchingSuffix(left, right) {
  let count = 0;
  while (count < left.length && count < right.length && left[left.length - count - 1] === right[right.length - count - 1]) count++;
  return count;
}

function matchingPrefix(left, right) {
  let count = 0;
  while (count < left.length && count < right.length && left[count] === right[count]) count++;
  return count;
}

// Positions are UTF-16 offsets, just like DOM Range offsets. Old numeric
// positions are intentionally not used to choose between ambiguous passages.
export function locateQuote(text, anchor, alreadyNormalized = false) {
  if (!anchor || anchor.version !== 1 || typeof anchor.exact !== 'string' || anchor.exact.length > MAX_EXACT_LENGTH) {
    return { status: 'unsupported', reason: 'invalid_anchor' };
  }
  const exact = normalizeAnchorText(anchor.exact);
  if (!exact) return { status: 'unsupported', reason: 'empty_anchor' };
  const normalized = alreadyNormalized ? text : normalizeAnchorText(text);
  const matches = [];
  let position = normalized.indexOf(exact);
  while (position !== -1) {
    matches.push(position);
    if (matches.length > MAX_MATCHES) return { status: 'ambiguous', reason: 'too_many_matches' };
    position = normalized.indexOf(exact, position + 1);
  }
  if (!matches.length) return { status: 'not_found', reason: 'source_changed' };
  if (matches.length === 1) return { status: 'found', start: matches[0], end: matches[0] + exact.length };
  const prefix = normalizeAnchorText(typeof anchor.prefix === 'string' ? anchor.prefix.slice(-CONTEXT_LENGTH) : '');
  const suffix = normalizeAnchorText(typeof anchor.suffix === 'string' ? anchor.suffix.slice(0, CONTEXT_LENGTH) : '');
  const contextLength = prefix.length + suffix.length;
  if (!contextLength) return { status: 'ambiguous', reason: 'repeated_quote' };
  const scores = matches.map(start => ({
    start,
    score: matchingSuffix(normalized.slice(Math.max(0, start - CONTEXT_LENGTH - 1), start).trimEnd(), prefix)
      + matchingPrefix(normalized.slice(start + exact.length, start + exact.length + CONTEXT_LENGTH + 1).trimStart(), suffix),
  })).sort((a, b) => b.score - a.score);
  const strongest = scores[0];
  if (strongest.score < Math.min(16, contextLength) || strongest.score === scores[1].score) {
    return { status: 'ambiguous', reason: 'repeated_quote' };
  }
  return { status: 'found', start: strongest.start, end: strongest.start + exact.length };
}

function hiddenElement(element, doc, cache) {
  if (cache.has(element)) return cache.get(element);
  let hidden = false;
  if (element.matches(EXCLUDED)) hidden = true;
  else {
    try {
      const style = doc.defaultView?.getComputedStyle(element);
      hidden = style?.display === 'none' || style?.visibility === 'hidden' || style?.visibility === 'collapse';
    } catch { /* Detached test documents may not expose computed styles. */ }
  }
  cache.set(element, hidden);
  return hidden;
}

export function createAnchorIndex(doc = document) {
  const root = doc.body || doc.documentElement;
  if (!root || !doc.createTreeWalker) return { status: 'unsupported', reason: 'missing_document' };
  const segments = [];
  const chunks = [];
  const styleCache = new WeakMap();
  if (hiddenElement(root, doc, styleCache)) return { status: 'unsupported', reason: 'restricted_document' };
  let length = 0, visited = 0;
  try {
    const walker = doc.createTreeWalker(root, 1 | 4, {
      acceptNode(node) {
        if (++visited > MAX_PAGE_NODES) throw new RangeError('page_limit');
        if (node.nodeType === 1) return hiddenElement(node, doc, styleCache) ? 2 : 3;
        return node.data ? 1 : 2;
      },
    });
    let node;
    while ((node = walker.nextNode())) {
      if (node.nodeType !== 3) continue;
      const data = node.data;
      if (length + data.length > MAX_PAGE_CHARACTERS) return { status: 'unsupported', reason: 'page_too_large' };
      segments.push({ node, start: length, end: length + data.length, data });
      chunks.push(data); length += data.length;
    }
  } catch { return { status: 'unsupported', reason: 'page_too_large' }; }
  const raw = chunks.join('');
  const starts = new Uint32Array(raw.length);
  const ends = new Uint32Array(raw.length);
  let count = 0;
  for (let cursor = 0; cursor < raw.length;) {
    if (SPACE.test(raw[cursor])) {
      const start = cursor;
      while (cursor < raw.length && SPACE.test(raw[cursor])) cursor++;
      if (count && cursor < raw.length) { starts[count] = start; ends[count] = cursor; count++; }
    } else {
      starts[count] = cursor; ends[count] = ++cursor; count++;
    }
  }
  return { status: 'ready', document: doc, root, text: normalizeAnchorText(raw), segments, starts: starts.subarray(0, count), ends: ends.subarray(0, count) };
}

function firstGreater(values, target) {
  let low = 0, high = values.length;
  while (low < high) { const middle = (low + high) >>> 1; if (values[middle] <= target) low = middle + 1; else high = middle; }
  return low;
}

function firstAtLeast(values, target) {
  let low = 0, high = values.length;
  while (low < high) { const middle = (low + high) >>> 1; if (values[middle] < target) low = middle + 1; else high = middle; }
  return low;
}

export function buildAnchor(range, doc = document) {
  if (!range || range.collapsed || range.startContainer?.ownerDocument !== doc) return null;
  const index = createAnchorIndex(doc);
  if (index.status !== 'ready') return null;
  let rawStart = null, rawEnd = null;
  try {
    for (const segment of index.segments) {
      if (!range.intersectsNode(segment.node)) continue;
      const start = range.startContainer === segment.node ? range.startOffset : 0;
      const end = range.endContainer === segment.node ? range.endOffset : segment.data.length;
      if (end <= start) continue;
      rawStart ??= segment.start + start;
      rawEnd = segment.start + end;
    }
  } catch { return null; }
  if (rawStart === null || rawEnd === null) return null;
  let start = firstGreater(index.ends, rawStart);
  let end = firstAtLeast(index.starts, rawEnd);
  while (start < end && index.text[start] === ' ') start++;
  while (end > start && index.text[end - 1] === ' ') end--;
  const exact = index.text.slice(start, end);
  if (!exact || exact.length > MAX_EXACT_LENGTH) return null;
  return { version: 1, exact, prefix: index.text.slice(Math.max(0, start - CONTEXT_LENGTH), start), suffix: index.text.slice(end, end + CONTEXT_LENGTH), start, end };
}

function segmentAt(segments, rawOffset, endBoundary = false) {
  let low = 0, high = segments.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (endBoundary ? segments[middle].end < rawOffset : segments[middle].end <= rawOffset) low = middle + 1;
    else high = middle;
  }
  return { segment: segments[low], index: low };
}

export function findAnchor(anchor, doc = document, preparedIndex = null) {
  const index = preparedIndex || createAnchorIndex(doc);
  if (index.status !== 'ready' || index.document !== doc) return { status: 'unsupported', reason: index.reason || 'invalid_index' };
  const match = locateQuote(index.text, anchor, true);
  if (match.status !== 'found') return match;
  const start = segmentAt(index.segments, index.starts[match.start]);
  const end = segmentAt(index.segments, index.ends[match.end - 1], true);
  if (!start.segment || !end.segment) return { status: 'not_found', reason: 'source_changed' };
  for (let cursor = start.index; cursor <= end.index; cursor++) {
    const segment = index.segments[cursor];
    if (!segment.node.isConnected || segment.node.data !== segment.data) return { status: 'not_found', reason: 'source_changed' };
  }
  try {
    const range = doc.createRange();
    range.setStart(start.segment.node, index.starts[match.start] - start.segment.start);
    range.setEnd(end.segment.node, index.ends[match.end - 1] - end.segment.start);
    return { status: 'found', range };
  } catch { return { status: 'not_found', reason: 'source_changed' }; }
}

function stateFor(doc) {
  if (!states.has(doc)) states.set(doc, { names: new Set(), sheet: null, style: null, fallbacks: new Set() });
  return states.get(doc);
}

function updateHighlightStyles(doc, state) {
  const rules = [...state.names].map(name => `::highlight(${name}){background-color:#e3edbb;color:inherit;text-decoration:underline;text-decoration-color:#7e9d50;}`).join('\n');
  try {
    if (!state.sheet) {
      state.sheet = new doc.defaultView.CSSStyleSheet();
    }
    if (!doc.adoptedStyleSheets.includes(state.sheet)) doc.adoptedStyleSheets = [...doc.adoptedStyleSheets, state.sheet];
    state.sheet.replaceSync(rules);
  } catch {
    if (!state.style) {
      state.style = doc.createElement('style'); state.style.dataset.mindnoteRoot = 'highlight-style';
      (doc.head || doc.documentElement).append(state.style);
    }
    state.style.textContent = rules;
  }
}

function scrollRange(range, doc) {
  const view = doc.defaultView;
  const element = range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement;
  try {
    element?.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
    const rect = [...range.getClientRects()].find(item => item.width > 0 && item.height > 0);
    if (rect) view.scrollBy({ top: rect.top - view.innerHeight * 0.35, left: 0, behavior: view.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
  } catch { /* Finding and saving a range should not depend on scrolling support. */ }
}

function fallbackHighlight(range, doc, state) {
  const host = doc.createElement('div'); host.dataset.mindnoteRoot = 'anchor-fallback';
  host.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483645;';
  const root = host.attachShadow({ mode: 'closed' });
  const paint = () => {
    root.replaceChildren();
    for (const rect of [...range.getClientRects()].slice(0, 60)) {
      if (!rect.width || !rect.height) continue;
      const marker = doc.createElement('div');
      marker.style.cssText = `position:absolute;left:${rect.left}px;top:${rect.top}px;width:${rect.width}px;height:${rect.height}px;background:#ddea9b66;outline:1px solid #8aa74f99;border-radius:2px;`;
      root.append(marker);
    }
  };
  let timer;
  const remove = () => { clearTimeout(timer); host.remove(); doc.defaultView.removeEventListener('scroll', paint, true); doc.defaultView.removeEventListener('resize', paint); state.fallbacks.delete(remove); };
  state.fallbacks.add(remove); doc.documentElement.append(host); paint();
  doc.defaultView.addEventListener('scroll', paint, true); doc.defaultView.addEventListener('resize', paint);
  timer = setTimeout(remove, 6000);
}

export function highlightAnchor(anchor, { id = 'selection', scroll = true, doc = document, index = null } = {}) {
  const result = findAnchor(anchor, doc, index);
  if (result.status !== 'found') return result;
  const state = stateFor(doc);
  const css = doc.defaultView?.CSS;
  const Highlight = doc.defaultView?.Highlight;
  if (css?.highlights && typeof Highlight === 'function') {
    const name = 'mindnote-' + String(id).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 80);
    css.highlights.set(name, new Highlight(result.range)); state.names.add(name);
    while (state.names.size > 50) { const oldest = state.names.values().next().value; css.highlights.delete(oldest); state.names.delete(oldest); }
    updateHighlightStyles(doc, state);
  } else {
    fallbackHighlight(result.range, doc, state);
  }
  if (scroll) scrollRange(result.range, doc);
  return result;
}

export function clearHighlights(doc = document) {
  const state = states.get(doc);
  if (!state) return;
  for (const name of state.names) doc.defaultView?.CSS?.highlights?.delete(name);
  if (state.sheet) {
    try { doc.adoptedStyleSheets = doc.adoptedStyleSheets.filter(sheet => sheet !== state.sheet); } catch {}
  }
  state.style?.remove();
  for (const remove of [...state.fallbacks]) remove();
  states.delete(doc);
}
