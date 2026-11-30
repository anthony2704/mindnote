import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createMindNoteServer } from '../server/app.mjs';
import { createAccountClient } from '../lib/account-client.js';
import { createRepository } from '../lib/model.js';

const PASSWORD = 'Account sync test 123!';

function memoryStorage() {
  const values = {};
  return {
    values,
    async get(keys) { return structuredClone(Object.fromEntries(keys.filter(key => key in values).map(key => [key, values[key]]))); },
    async set(patch) { Object.assign(values, structuredClone(patch)); },
  };
}

async function fixture(t, options = {}) {
  const app = createMindNoteServer(options);
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  t.after(() => app.close());
  const client = createAccountClient({ baseUrl: `http://127.0.0.1:${app.server.address().port}` });
  async function register(email) { return client.register({ email, password: PASSWORD }); }
  async function login(email) { return client.login({ email, password: PASSWORD }); }
  return { app, client, register, login };
}

function device() { const storage = memoryStorage(); return { repo: createRepository(storage), storage }; }

async function sync(repo, client) {
  const snapshot = await repo.getSyncSnapshot();
  assert.ok(snapshot, 'Device has an authenticated account');
  const response = await client.sync(snapshot.session.token, snapshot.changes);
  const remaining = await repo.applySync(snapshot, response);
  return { snapshot, response, remaining };
}

test('guest notes work without a server and only move into an account after explicit consent', async t => {
  const { client, register } = await fixture(t);
  const { repo } = device();
  const guest = await repo.addNote({ text: 'Giữ riêng trên máy trước' });
  assert.equal((await repo.getState()).account.user, null);
  assert.equal(await repo.getSyncSnapshot(), null);
  const session = await register('guest-import@example.com');
  await repo.activateAccount(session);
  let state = await repo.getState();
  assert.equal(state.notes.length, 0);
  assert.equal(state.account.guestNoteCount, 1);
  assert.deepEqual((await client.sync(session.token, [])).records, []);
  await repo.importGuestNotes();
  state = await repo.getState();
  assert.equal(state.notes[0].id, guest.id);
  assert.equal(state.account.guestNoteCount, 0);
  assert.equal(state.notes[0].sync.dirty, true);
  await sync(repo, client);
  assert.equal((await client.sync(session.token, [])).records[0].note.text, guest.text);
  await repo.clearAccount();
  assert.equal((await repo.getState()).notes.length, 0);
});

test('rich lists, code and source anchors survive HTTP sync to another device', async t => {
  const { client, register, login } = await fixture(t);
  const first = device().repo, second = device().repo;
  const session = await register('rich-two-devices@example.com');
  await first.activateAccount(session); await second.activateAccount(await login(session.user.email));
  const content = { version: 1, nodes: [
    { type: 'ul', children: [{ type: 'li', children: [{ type: 'text', text: 'Học một điều mới' }] }] },
    { type: 'pre', children: [{ type: 'code', language: 'js', children: [{ type: 'text', text: 'if (ready) {\n  save();\n\n\n  read();\n}\n' }] }] },
  ] };
  const anchor = { version: 1, exact: 'Học một điều mới', prefix: 'Trước ', suffix: ' Sau', start: 6, end: 21 };
  const original = await first.addNote({ text: anchor.exact, url: 'https://example.com/article', content, anchor });
  await sync(first, client); await sync(second, client);
  let pulled = (await second.getState()).notes[0];
  assert.deepEqual(pulled.content, original.content); assert.deepEqual(pulled.anchor, original.anchor);
  await second.updateNote(pulled.id, { comment: 'Đọc lại trên máy khác' });
  await sync(second, client); await sync(first, client);
  pulled = (await first.getState()).notes[0];
  assert.deepEqual(pulled.content, original.content); assert.deepEqual(pulled.anchor, original.anchor);
  assert.equal(pulled.comment, 'Đọc lại trên máy khác');
});

test('guest and multiple account notes/settings stay separate in one browser', async t => {
  const { client, register } = await fixture(t);
  const alice = await register('isolation-alice@example.com');
  const bob = await register('isolation-bob@example.com');
  const { repo } = device();
  const guest = await repo.addNote({ text: 'Ghi chú khách' });
  await repo.saveSettings({ defaultDestination: 'local', telegram: { botToken: 'guest-only-token', chatId: '123' } });
  await repo.activateAccount(alice);
  await repo.importNotes([{ id: 'shared-note-id', text: 'Chỉ Alice đọc được' }]);
  await repo.saveSettings({ defaultDestination: 'local', telegram: { botToken: 'alice-only-token', chatId: '456' } });
  await sync(repo, client);
  const publicState = await repo.getState();
  assert.ok(!JSON.stringify(publicState.account).includes(alice.token));
  await repo.clearAccount();
  assert.equal((await repo.getState()).notes[0].id, guest.id);
  await repo.activateAccount(bob);
  assert.equal((await repo.getState()).notes.length, 0);
  assert.equal((await repo.getState()).settings.telegram.botToken, '');
  await repo.importNotes([{ id: 'shared-note-id', text: 'Chỉ Bob đọc được' }]);
  await sync(repo, client);
  assert.equal((await client.sync(alice.token, [])).records[0].note.text, 'Chỉ Alice đọc được');
  assert.equal((await client.sync(bob.token, [])).records[0].note.text, 'Chỉ Bob đọc được');
  await repo.clearAccount();
  await repo.activateAccount(alice);
  assert.equal((await repo.getState()).notes[0].text, 'Chỉ Alice đọc được');
  assert.equal((await repo.getState()).settings.telegram.botToken, 'alice-only-token');
});

test('two devices pull cloud notes, edits, and deletions through real HTTP sync', async t => {
  const { client, register, login } = await fixture(t);
  const firstSession = await register('two-devices@example.com');
  const secondSession = await login(firstSession.user.email);
  const first = device().repo, second = device().repo;
  await first.activateAccount(firstSession);
  await second.activateAccount(secondSession);
  const original = await first.addNote({ text: 'Học một điều mới', title: 'Bài học', url: 'https://example.com/article', tags: ['học tập'] });
  await sync(first, client);
  await sync(second, client);
  let pulled = (await second.getState()).notes[0];
  assert.equal(pulled.id, original.id);
  assert.equal(pulled.text, original.text);
  assert.equal(pulled.sync.revision, 1);
  assert.equal(pulled.sync.dirty, false);
  await second.updateNote(original.id, { comment: 'Đã áp dụng từ máy thứ hai', reviewed: true });
  await sync(second, client);
  await sync(first, client);
  pulled = (await first.getState()).notes[0];
  assert.equal(pulled.comment, 'Đã áp dụng từ máy thứ hai');
  assert.equal(pulled.reviewed, true);
  await second.deleteNote(original.id);
  await sync(second, client);
  await sync(first, client);
  assert.equal((await first.getState()).notes.length, 0);
  assert.equal((await second.getState()).account.pendingCount, 0);
  const cloud = (await client.sync(firstSession.token, [])).records;
  assert.equal(cloud[0].deleted, true);
  assert.equal(cloud[0].revision, 3);
});

test('concurrent edits preserve the newer remote original and the unsent local copy', async t => {
  const { client, register, login } = await fixture(t);
  const session = await register('conflicting-edits@example.com');
  const first = device().repo, second = device().repo;
  await first.activateAccount(session);
  await second.activateAccount(await login(session.user.email));
  const note = await first.addNote({ text: 'Phiên bản chung ban đầu', title: 'Ý tưởng' });
  await sync(first, client); await sync(second, client);
  await first.updateNote(note.id, { text: 'Bản mới từ thiết bị một' });
  await sync(first, client);
  await second.updateNote(note.id, { text: 'Bản sửa ngoại tuyến từ thiết bị hai' });
  const conflicted = await sync(second, client);
  assert.deepEqual(conflicted.response.conflicts, [note.id]);
  assert.equal(conflicted.remaining, 1);
  const state = await second.getState();
  assert.equal(state.notes.length, 2);
  assert.equal(state.notes.find(item => item.id === note.id).text, 'Bản mới từ thiết bị một');
  const preserved = state.notes.find(item => item.id !== note.id);
  assert.equal(preserved.text, 'Bản sửa ngoại tuyến từ thiết bị hai');
  assert.match(preserved.title, /bản trên máy/);
  assert.equal(preserved.sync.dirty, true);
  await sync(second, client); await sync(first, client);
  assert.equal((await first.getState()).notes.length, 2);
});

test('an acknowledgement cannot overwrite a newer edit made while HTTP was in flight', async t => {
  const { client, register } = await fixture(t);
  const session = await register('inflight-edit@example.com');
  const { repo } = device();
  await repo.activateAccount(session);
  const note = await repo.addNote({ text: 'Đã gửi đi nhưng chưa nhận xác nhận' });
  const snapshot = await repo.getSyncSnapshot();
  const response = await client.sync(snapshot.session.token, snapshot.changes);
  await repo.updateNote(note.id, { text: 'Sửa trong khi chờ mạng', comment: 'Không được ghi đè' });
  assert.equal(await repo.applySync(snapshot, response), 1);
  const kept = (await repo.getState()).notes[0];
  assert.equal(kept.text, 'Sửa trong khi chờ mạng');
  assert.equal(kept.comment, 'Không được ghi đè');
  assert.equal(kept.sync.revision, 1);
  assert.equal(kept.sync.dirty, true);
  await sync(repo, client);
  const cloud = (await client.sync(session.token, [])).records[0];
  assert.equal(cloud.note.text, kept.text);
  assert.equal(cloud.revision, 2);
});

test('a deletion made during an in-flight create advances its base revision and remains deleted', async t => {
  const { client, register } = await fixture(t);
  const session = await register('inflight-delete@example.com');
  const { repo } = device();
  await repo.activateAccount(session);
  const note = await repo.addNote({ text: 'Xóa trong khi chờ mạng' });
  const snapshot = await repo.getSyncSnapshot();
  const response = await client.sync(snapshot.session.token, snapshot.changes);
  await repo.deleteNote(note.id);
  assert.equal(await repo.applySync(snapshot, response), 1);
  assert.equal((await repo.getState()).notes.length, 0);
  assert.equal((await repo.getSyncSnapshot()).changes[0].revision, 1);
  await sync(repo, client);
  assert.equal((await client.sync(session.token, [])).records[0].deleted, true);
});

test('expired sessions keep offline edits isolated and stale responses cannot enter a different account', async t => {
  let instant = Date.now();
  const { client, register, login } = await fixture(t, { now: () => instant, sessionTtlMs: 1000 });
  const alice = await register('expired-alice@example.com');
  const { repo } = device();
  await repo.activateAccount(alice);
  const note = await repo.addNote({ text: 'Riêng Alice, chưa gửi lên' });
  const snapshot = await repo.getSyncSnapshot();
  const pendingResponse = await client.sync(alice.token, snapshot.changes);
  await repo.updateNote(note.id, { text: 'Sửa riêng Alice sau lần gửi' });
  instant += 1001;
  await assert.rejects(client.sync(alice.token, []), error => error.status === 401);
  await repo.setSyncStatus(alice.user.id, { token: '', syncStatus: 'auth_required' }, alice.token);
  assert.equal(await repo.getSyncSnapshot(), null);
  assert.equal((await repo.getState()).notes[0].text, 'Sửa riêng Alice sau lần gửi');
  const bob = await register('expired-bob@example.com');
  await repo.activateAccount(bob);
  assert.equal(await repo.applySync(snapshot, pendingResponse), null);
  assert.equal((await repo.getState()).notes.length, 0);
  await repo.addNote({ text: 'Dữ liệu của Bob' });
  await sync(repo, client);
  assert.deepEqual((await client.sync(bob.token, [])).records.map(record => record.note.text), ['Dữ liệu của Bob']);
  await repo.clearAccount();
  await repo.activateAccount(await login(alice.user.email));
  assert.equal((await repo.getState()).notes[0].text, 'Sửa riêng Alice sau lần gửi');
  await sync(repo, client);
  const restored = (await repo.getState()).notes;
  assert.ok(restored.some(item => item.text === 'Sửa riêng Alice sau lần gửi'));
  assert.ok(restored.every(item => item.text !== 'Dữ liệu của Bob'));
});

test('moving guest notes never drops same-ID content or collides with an account tombstone', async t => {
  const { client, register } = await fixture(t);
  const session = await register('guest-collision@example.com');
  const { repo } = device();
  await repo.importNotes([{ id: 'same-id', text: 'Bản khách cần giữ' }, { id: 'deleted-id', text: 'Bản khách trùng mã đã xóa' }]);
  await repo.activateAccount(session);
  await repo.importNotes([{ id: 'same-id', text: 'Bản riêng trong tài khoản' }, { id: 'deleted-id', text: 'Bản tài khoản sẽ xóa' }]);
  await sync(repo, client);
  await repo.deleteNote('deleted-id');
  await repo.importGuestNotes();
  const state = await repo.getState();
  assert.equal(state.account.guestNoteCount, 0);
  assert.ok(state.notes.some(note => note.text === 'Bản khách cần giữ'));
  assert.ok(state.notes.some(note => note.text === 'Bản riêng trong tài khoản'));
  assert.ok(state.notes.some(note => note.text === 'Bản khách trùng mã đã xóa'));
  const snapshot = await repo.getSyncSnapshot();
  assert.equal(new Set(snapshot.changes.map(item => item.id)).size, snapshot.changes.length);
  const result = await sync(repo, client);
  assert.equal(result.remaining, 0);
});
