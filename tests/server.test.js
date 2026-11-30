import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { createMindNoteServer } from '../server/app.mjs';

const PASSWORD = 'A test password 123!';

async function fixture(t, options = {}) {
  const app = createMindNoteServer(options);
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  t.after(() => app.close());
  const base = `http://127.0.0.1:${app.server.address().port}`;
  async function request(route, { token, body, method = body === undefined ? 'GET' : 'POST', headers = {} } = {}) {
    const response = await fetch(base + route, {
      method, headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const result = response.status === 204 ? null : await response.json();
    return { status: response.status, result, headers: response.headers };
  }
  async function register(email = `person-${randomUUID()}@example.com`) {
    const response = await request('/v1/auth/register', { body: { email, password: PASSWORD } });
    assert.equal(response.status, 201, JSON.stringify(response.result));
    return response.result;
  }
  async function sync(token, changes = [], extra = {}) {
    return request('/v1/sync', { token, body: { changes, ...extra } });
  }
  return { ...app, request, register, sync, base };
}

function change(id = 'note-1', overrides = {}) {
  return {
    id, revision: 0, mutationId: randomUUID(), deleted: false,
    note: { id, text: 'Một điều đáng nhớ 🌱', title: 'Bài đọc', url: 'https://example.com/article', createdAt: '2026-11-27T10:00:00.000Z', updatedAt: '2026-11-27T10:00:00.000Z', tags: ['học tập'], comment: 'Đọc lại sau', reviewed: false },
    ...overrides,
  };
}

test('account registration normalizes email and stores only password/token hashes', async t => {
  const app = await fixture(t);
  const account = await app.register('  Person@Example.com  ');
  assert.equal(account.user.email, 'person@example.com');
  assert.match(account.token, /^[A-Za-z0-9_-]{43}$/);
  assert.ok(Date.parse(account.expiresAt) > Date.now());
  const storedUser = app.db.prepare('SELECT * FROM users').get();
  assert.equal(storedUser.password_hash.length, 128);
  assert.ok(!JSON.stringify(storedUser).includes(PASSWORD));
  const storedSession = app.db.prepare('SELECT * FROM sessions').get();
  assert.equal(storedSession.token_hash, createHash('sha256').update(account.token).digest('hex'));
  assert.ok(!JSON.stringify(storedSession).includes(account.token));
  const me = await app.request('/v1/auth/me', { token: account.token });
  assert.deepEqual(me.result, { ok: true, user: account.user });
  assert.equal(me.headers.get('cache-control'), 'no-store');
});

test('login rejects wrong passwords and unknown email, valid login creates independent revocable sessions', async t => {
  const app = await fixture(t);
  const first = await app.register('person@example.com');
  const wrong = await app.request('/v1/auth/login', { body: { email: first.user.email, password: 'Wrong password 123!' } });
  const unknown = await app.request('/v1/auth/login', { body: { email: 'unknown@example.com', password: PASSWORD } });
  assert.equal(wrong.status, 401);
  assert.deepEqual(wrong.result, unknown.result);
  const login = await app.request('/v1/auth/login', { body: { email: 'PERSON@example.com', password: PASSWORD } });
  assert.equal(login.status, 200);
  assert.notEqual(login.result.token, first.token);
  assert.equal((await app.request('/v1/auth/logout', { method: 'POST', token: first.token })).status, 200);
  assert.equal((await app.request('/v1/auth/me', { token: first.token })).status, 401);
  assert.equal((await app.request('/v1/auth/me', { token: login.result.token })).status, 200);
});

test('sessions expire and no unauthenticated note synchronization is accepted', async t => {
  let instant = Date.now();
  const app = await fixture(t, { now: () => instant, sessionTtlMs: 1000 });
  const account = await app.register();
  assert.equal((await app.sync('', [change()])).status, 401);
  instant += 1001;
  const expired = await app.sync(account.token, [change()]);
  assert.equal(expired.status, 401);
  assert.equal(expired.result.code, 'SESSION_EXPIRED');
  assert.equal(app.db.prepare('SELECT count(*) AS n FROM notes').get().n, 0);
});

test('two accounts with identical note IDs cannot read or overwrite each other', async t => {
  const app = await fixture(t);
  const alice = await app.register('alice@example.com');
  const bob = await app.register('bob@example.com');
  const aliceChange = change('same-id');
  aliceChange.note.text = 'Riêng của Alice';
  assert.equal((await app.sync(alice.token, [aliceChange])).status, 200);
  assert.deepEqual((await app.sync(bob.token, [], { userId: alice.user.id })).result.records, []);
  const bobChange = change('same-id');
  bobChange.note.text = 'Riêng của Bob';
  await app.sync(bob.token, [bobChange], { userId: alice.user.id });
  assert.equal((await app.sync(alice.token)).result.records[0].note.text, 'Riêng của Alice');
  assert.equal((await app.sync(bob.token)).result.records[0].note.text, 'Riêng của Bob');
});

test('sync uses optimistic revisions and idempotent mutation retries without dropping stale edits silently', async t => {
  const app = await fixture(t);
  const { token } = await app.register();
  const initial = change();
  let result = (await app.sync(token, [initial])).result;
  assert.equal(result.records[0].revision, 1);
  result = (await app.sync(token, [initial])).result;
  assert.equal(result.records[0].revision, 1);
  assert.deepEqual(result.conflicts, []);
  const edited = change(initial.id, { revision: 1 });
  edited.note.text = 'Phiên bản mới';
  result = (await app.sync(token, [edited])).result;
  assert.equal(result.records[0].revision, 2);
  const stale = change(initial.id, { revision: 1 });
  stale.note.text = 'Sửa từ máy chưa đồng bộ';
  result = (await app.sync(token, [stale])).result;
  assert.deepEqual(result.conflicts, [initial.id]);
  assert.equal(result.records[0].note.text, edited.note.text);
  assert.equal(result.records[0].revision, 2);
});

test('deletions retain tombstones and stale clients cannot resurrect notes', async t => {
  const app = await fixture(t);
  const { token } = await app.register();
  const initial = change();
  await app.sync(token, [initial]);
  const deletion = { id: initial.id, revision: 1, mutationId: randomUUID(), deleted: true };
  let result = (await app.sync(token, [deletion])).result;
  assert.deepEqual(result.records, [{ id: initial.id, revision: 2, mutationId: deletion.mutationId, deleted: true, note: null }]);
  result = (await app.sync(token, [change(initial.id, { revision: 1 })])).result;
  assert.deepEqual(result.conflicts, [initial.id]);
  assert.equal(result.records[0].deleted, true);
});

test('whole sync batch is validated before writes, with duplicates and oversized values rejected', async t => {
  const app = await fixture(t);
  const { token } = await app.register();
  const valid = change('valid');
  const invalid = change('invalid'); invalid.note.text = '';
  assert.equal((await app.sync(token, [valid, invalid])).status, 400);
  assert.equal((await app.sync(token)).result.records.length, 0);
  assert.equal((await app.sync(token, [valid, valid])).status, 400);
  assert.equal((await app.sync(token, Array.from({ length: 21 }, (_, i) => change(`note-${i}`)))).status, 400);
  const oversized = change(); oversized.note.text = 'x'.repeat(100001);
  assert.equal((await app.sync(token, [oversized])).status, 400);
  assert.equal((await app.sync(token)).result.records.length, 0);
});

test('sync response strips credentials, delivery state, and unsafe URL schemes', async t => {
  const app = await fixture(t);
  const { token } = await app.register();
  const input = change();
  Object.assign(input.note, { url: 'javascript:alert(1)', botToken: 'must-not-leak', sync: { secret: 'private' }, delivery: { telegram: { error: 'private' } }, reviewed: true });
  const result = (await app.sync(token, [input])).result;
  assert.equal(result.records[0].note.url, '');
  assert.equal(result.records[0].note.reviewed, true);
  assert.deepEqual(Object.keys(result.records[0].note).sort(), ['id','text','title','url','createdAt','updatedAt','tags','comment','reviewed'].sort());
  assert.ok(!JSON.stringify(result).includes('must-not-leak'));
  assert.ok(!JSON.stringify(result).includes(token));
});

test('quota failure rolls back the entire transaction', async t => {
  const app = await fixture(t, { maxAccountBytes: 800 });
  const { token } = await app.register();
  const initial = change('small');
  await app.sync(token, [initial]);
  const large = change('large'); large.note.text = 'x'.repeat(1000);
  const deletion = { id: initial.id, revision: 1, mutationId: randomUUID(), deleted: true };
  const response = await app.sync(token, [deletion, large]);
  assert.equal(response.status, 413);
  assert.equal(response.result.code, 'ACCOUNT_LIMIT');
  const records = (await app.sync(token)).result.records;
  assert.equal(records.length, 1);
  assert.equal(records[0].deleted, false);
  assert.equal(records[0].revision, 1);
});

test('CORS allows extension origins only by default and uses exact configured origins', async t => {
  const app = await fixture(t);
  const origin = 'chrome-extension://' + 'a'.repeat(32);
  const allowed = await app.request('/health', { headers: { Origin: origin } });
  assert.equal(allowed.status, 200);
  assert.equal(allowed.headers.get('access-control-allow-origin'), origin);
  assert.equal((await app.request('/health', { headers: { Origin: 'https://untrusted.example' } })).status, 403);
  assert.equal((await app.request('/health', { headers: { Origin: 'chrome-extension://anything' } })).status, 403);
  const configured = await fixture(t, { allowedOrigins: ['https://notes.example'] });
  const preflight = await configured.request('/v1/sync', { method: 'OPTIONS', headers: { Origin: 'https://notes.example' } });
  assert.equal(preflight.status, 204);
  assert.equal((await configured.request('/health', { headers: { Origin: origin } })).status, 403);
});

test('auth rate limiting responds safely and does not perform unlimited password hashing', async t => {
  const app = await fixture(t, { authRateLimit: 2 });
  await app.register();
  await app.request('/v1/auth/login', { body: { email: 'unknown@example.com', password: PASSWORD } });
  const blocked = await app.request('/v1/auth/login', { body: { email: 'unknown@example.com', password: PASSWORD } });
  assert.equal(blocked.status, 429);
  assert.equal(blocked.result.code, 'RATE_LIMITED');
  assert.ok(Number(blocked.headers.get('retry-after')) > 0);
});

test('content types and body size are enforced without leaking parser details', async t => {
  const app = await fixture(t);
  const wrongType = await app.request('/v1/auth/register', { body: { email: 'a@example.com', password: PASSWORD }, headers: { 'Content-Type': 'text/plain' } });
  assert.equal(wrongType.status, 415);
  const raw = await fetch(app.base + '/v1/auth/register', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{broken JSON' });
  assert.equal(raw.status, 400);
  assert.ok(!(await raw.text()).includes('SyntaxError'));
  const large = await app.request('/v1/auth/register', { body: { email: 'a@example.com', password: 'a'.repeat(20000) } });
  assert.equal(large.status, 413);
});

test('SQLite accounts and notes survive server recreation', async t => {
  const directory = path.resolve('.tmp', `server-test-${randomUUID()}`);
  await mkdir(directory, { recursive: true });
  const dbPath = path.join(directory, 'mindnote.sqlite');
  const first = await fixture(t, { dbPath });
  const account = await first.register('persistent@example.com');
  await first.sync(account.token, [change()]);
  await first.close();
  const second = await fixture(t, { dbPath });
  const restored = await second.sync(account.token);
  assert.equal(restored.status, 200);
  assert.equal(restored.result.records[0].note.text, 'Một điều đáng nhớ 🌱');
});
