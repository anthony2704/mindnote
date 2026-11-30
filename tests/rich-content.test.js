import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeRichContent, normalizeAnchor, richContentToMarkdown } from '../lib/rich-content.js';
import { createNote, patchNote, createRepository } from '../lib/model.js';
import { publicNote } from '../lib/sync.js';

const text = value => ({ type: 'text', text: value });
const tag = (type, ...children) => ({ type, children });
const rich = (...nodes) => ({ version: 1, nodes });
const anchor = { version: 1, exact: 'Giữ lại điều đáng nhớ', prefix: 'Trước ', suffix: ' sau', start: 10, end: 31 };

test('allowlisted rich data drops executable attributes and unsafe link schemes', () => {
  const content = normalizeRichContent(rich({ type: 'a', href: 'javascript:alert(1)', onclick: 'attack()', style: 'display:none', children: [text('Liên kết')] },
    { type: 'a', href: 'https://alice:password@example.com/path', children: [text('Nguồn')] }));
  assert.equal(content.nodes[0].href, undefined); assert.equal(content.nodes[0].onclick, undefined); assert.equal(content.nodes[0].style, undefined);
  assert.equal(content.nodes[1].href, 'https://example.com/path');
  for (const type of ['script','iframe','img','svg','style','input']) assert.throws(() => normalizeRichContent(rich(tag(type, text('x')))), /hợp lệ/);
});

test('format size/depth limits fail instead of persisting unbounded imported trees', () => {
  assert.throws(() => normalizeRichContent(rich(...Array.from({ length: 2001 }, () => text('x')))), /phức tạp/);
  assert.throws(() => normalizeRichContent(rich(text('x'.repeat(100001)))), /quá dài/);
  let nested = text('x'); for (let index = 0; index < 22; index++) nested = tag('p', nested);
  assert.throws(() => normalizeRichContent(rich(nested)), /phức tạp/);
  assert.throws(() => normalizeAnchor({ version: 1, exact: ' ' }), /chưa hợp lệ/);
});

test('Markdown preserves code indentation, blank lines and embedded backticks', () => {
  const code = 'function chào() {\n  const value = "```";\n\n\n  return "Tiếng Việt 🌱";\n}\n';
  const markdown = richContentToMarkdown(rich(tag('pre', { type: 'code', language: 'javascript', children: [text(code)] })));
  assert.ok(markdown.startsWith('````javascript\n'));
  assert.ok(markdown.includes(code));
  assert.ok(markdown.endsWith('````'));
});

test('Markdown retains semantic lists, inline emphasis, links and tables', () => {
  const markdown = richContentToMarkdown(rich(
    tag('p', text('Một '), tag('strong', text('ý tưởng')), text(' tốt.')),
    { type: 'ol', start: 3, children: [tag('li', text('Đọc')), tag('li', text('Thử'))] },
    tag('table', tag('thead', tag('tr', tag('th', text('Tên')), tag('th', text('Giá trị')))), tag('tbody', tag('tr', tag('td', text('A | B')), tag('td', tag('code', text('x|y'))))))), 'fallback');
  assert.ok(markdown.includes('**ý tưởng**')); assert.ok(markdown.includes('3. Đọc\n4. Thử'));
  assert.ok(markdown.includes('| Tên | Giá trị |')); assert.ok(markdown.includes('A \\| B')); assert.ok(markdown.includes('`x\\|y`'));
  assert.equal(richContentToMarkdown(undefined, 'Ghi chú cũ'), 'Ghi chú cũ');
});

test('rich content and anchors survive public export, import, guest transfer and sync snapshots', async () => {
  const values = {};
  const repo = createRepository({ async get(keys) { return structuredClone(Object.fromEntries(keys.map(key => [key, values[key]]))); }, async set(patch) { Object.assign(values, structuredClone(patch)); } });
  const note = await repo.addNote({ text: anchor.exact, url: 'https://example.com/page', content: rich(tag('p', tag('strong', text(anchor.exact)))), anchor });
  assert.deepEqual(publicNote(note).content, note.content); assert.deepEqual(publicNote(note).anchor, note.anchor);
  await repo.activateAccount({ user: { id: 'rich-account', email: 'rich@example.com' }, token: 'a-realistic-test-session', expiresAt: '2030-01-01T00:00:00Z' }, { importGuestNotes: true });
  const snapshot = await repo.getSyncSnapshot();
  assert.deepEqual(snapshot.changes[0].note.content, note.content); assert.deepEqual(snapshot.changes[0].note.anchor, note.anchor);
  const response = { records: [{ id: note.id, revision: 1, mutationId: snapshot.changes[0].mutationId, deleted: false, note: publicNote(note) }], conflicts: [] };
  await repo.applySync(snapshot, response);
  assert.deepEqual((await repo.getState()).notes[0].content, note.content);
});

test('editing the plain text invalidates old formatting and source anchor', () => {
  const note = createNote({ text: anchor.exact, url: 'https://example.com', anchor, content: rich(tag('p', text(anchor.exact))) });
  assert.deepEqual(patchNote(note, { comment: 'Giữ định dạng' }).content, note.content);
  const changed = patchNote(note, { text: 'Đoạn khác' });
  assert.equal(changed.content, undefined); assert.equal(changed.anchor, undefined);
  assert.equal(createNote({ text: 'Nhập tay', anchor }).anchor, undefined, 'A manual note has no source to restore');
});
