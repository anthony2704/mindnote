import test from 'node:test';
import assert from 'node:assert/strict';
import { createNote, patchNote, safeUrl, createRepository, NOTES_KEY, SETTINGS_KEY, MAX_TEXT_LENGTH } from '../lib/model.js';

function memoryStorage() {
  const values = {};
  return {
    async get(keys) { return structuredClone(Object.fromEntries(keys.map(key => [key, values[key]]))); },
    async set(patch) { await new Promise(resolve => setTimeout(resolve, 1)); Object.assign(values, structuredClone(patch)); },
  };
}

test('captured text keeps paragraph breaks, context, and Unicode', () => {
  const note = createNote({ text: '  Học mỗi ngày 🌱\r\n\r\nGiữ điều đáng nhớ.  ', title: 'Bài đọc', url: 'https://example.com/article', tags: ['học tập'], comment: 'Áp dụng tuần này' });
  assert.equal(note.text, 'Học mỗi ngày 🌱\n\nGiữ điều đáng nhớ.');
  assert.equal(note.url, 'https://example.com/article');
  assert.equal(note.reviewed, false);
  assert.equal(note.delivery.telegram.status, 'not_requested');
  assert.deepEqual(note.tags, ['học tập']);
  assert.ok(note.id);
});

test('unsafe links cannot become source hyperlinks and URL passwords are removed', () => {
  assert.equal(safeUrl('javascript:alert(1)'), '');
  assert.equal(safeUrl('file:///private/document'), '');
  assert.equal(safeUrl('https://alice:secret@example.com/page?q=1'), 'https://example.com/page?q=1');
});

test('empty or oversized notes fail explicitly instead of silently losing text', () => {
  assert.throws(() => createNote({ text: ' \n ' }), /bôi đen/);
  assert.throws(() => createNote({ text: 'x'.repeat(MAX_TEXT_LENGTH + 1) }), /quá dài/);
});

test('editing metadata cannot overwrite id, source, or delivery status', () => {
  const note = createNote({ text: 'Một điều hay', url: 'https://example.com' });
  const updated = patchNote(note, { id: 'other', url: 'javascript:alert(1)', delivery: {}, tags: ' #ý tưởng, học tập, ý tưởng ', comment: 'Ghi nhớ', reviewed: true });
  assert.equal(updated.id, note.id);
  assert.equal(updated.url, note.url);
  assert.equal(updated.delivery, note.delivery);
  assert.deepEqual(updated.tags, ['ý tưởng', 'học tập']);
  assert.equal(updated.reviewed, true);
  assert.throws(() => patchNote(note, { text: '' }), /không được/);
});

test('simultaneous saves and edits do not overwrite each other', async () => {
  const repo = createRepository(memoryStorage());
  const notes = await Promise.all(Array.from({ length: 40 }, (_, index) => repo.addNote({ text: `Ghi chú ${index}` })));
  await Promise.all(notes.map((note, index) => repo.updateNote(note.id, { comment: `Bổ sung ${index}` })));
  const state = await repo.getState();
  assert.equal(state.notes.length, 40);
  assert.equal(new Set(state.notes.map(note => note.id)).size, 40);
  for (const [index, note] of notes.entries()) assert.equal(state.notes.find(item => item.id === note.id).comment, `Bổ sung ${index}`);
});

test('failed storage does not poison later saves or claim success', async () => {
  const storage = memoryStorage();
  const write = storage.set;
  let fail = true;
  storage.set = async patch => { if (fail) { fail = false; throw new Error('quota'); } return write(patch); };
  const repo = createRepository(storage);
  await assert.rejects(repo.addNote({ text: 'Chưa được lưu' }), /Không thể lưu/);
  await repo.addNote({ text: 'Được lưu' });
  assert.equal((await repo.getState()).notes.length, 1);
});

test('notes survive repository recreation and settings remain separate', async () => {
  const storage = memoryStorage();
  const repo = createRepository(storage);
  const note = await repo.addNote({ text: 'Không mất khi đóng cửa sổ' });
  await repo.saveSettings({ defaultDestination: 'local', telegram: { botToken: '', chatId: '' } });
  const recreated = createRepository(storage);
  assert.equal((await recreated.getState()).notes[0].id, note.id);
  assert.deepEqual((await storage.get([SETTINGS_KEY]))[SETTINGS_KEY].telegram, { botToken: '', chatId: '' });
  await recreated.deleteNote(note.id);
  assert.deepEqual((await storage.get([NOTES_KEY]))[NOTES_KEY], []);
});
