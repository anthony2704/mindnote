import test from 'node:test';
import assert from 'node:assert/strict';
import { AccountApiError, createAccountClient, getAccountPermissionOrigin } from '../lib/account-client.js';

const session = { ok: true, user: { id: 'account-1', email: 'reader@example.com' }, token: 'TEST_SESSION_NOT_REAL', expiresAt: '2026-12-27T00:00:00.000Z' };
const jsonResponse = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

test('account client allows HTTPS and local development only, without credentials or URL secrets', () => {
  assert.equal(getAccountPermissionOrigin('https://notes.example.com:9443/api/'), 'https://notes.example.com/*');
  assert.equal(getAccountPermissionOrigin('http://127.0.0.1:8787'), 'http://127.0.0.1/*');
  for (const url of ['http://notes.example.com', 'https://user:password@notes.example.com', 'https://notes.example.com/?token=secret', 'https://notes.example.com/#secret', 'javascript:alert(1)', 'http://127.0.0.1.evil.test']) {
    assert.throws(() => createAccountClient({ baseUrl: url }), AccountApiError);
  }
});

test('registration, login, and authenticated requests use the agreed API without cookies', async () => {
  const calls = [];
  const client = createAccountClient({ baseUrl: 'https://notes.example.com/', fetchImpl: async (url, options) => {
    calls.push({ url, options });
    return jsonResponse(url.endsWith('/sync') ? { ok: true, records: [], conflicts: [] } : session);
  } });
  assert.deepEqual(await client.register({ email: 'reader@example.com', password: 'a-strong-test-password' }), session);
  await client.login({ email: 'reader@example.com', password: 'a-strong-test-password' });
  await client.me(session.token);
  await client.sync(session.token, [{ id: 'note-1', revision: 0, mutationId: 'mutation-1', deleted: false, note: { text: 'Một điều hay' } }]);
  await client.logout(session.token);
  assert.deepEqual(calls.map(call => call.url), ['/v1/auth/register', '/v1/auth/login', '/v1/auth/me', '/v1/sync', '/v1/auth/logout'].map(path => 'https://notes.example.com' + path));
  assert.equal(calls[0].options.headers.Authorization, undefined);
  assert.deepEqual(JSON.parse(calls[0].options.body), { email: 'reader@example.com', password: 'a-strong-test-password' });
  assert.equal(calls[2].options.method, 'GET');
  assert.equal(calls[2].options.body, undefined);
  assert.equal(calls[2].options.headers.Authorization, 'Bearer ' + session.token);
  assert.ok(calls.every(call => call.options.credentials === 'omit' && call.options.redirect === 'error' && call.options.cache === 'no-store'));
  assert.equal(JSON.parse(calls[3].options.body).changes.length, 1);
});

test('HTTP and transport errors never expose server response text, tokens, passwords, or URLs', async () => {
  const secret = 'SECRET_PASSWORD_AND_TOKEN';
  for (const status of [400, 401, 403, 409, 413, 429, 500]) {
    const client = createAccountClient({ baseUrl: 'https://notes.example.com', fetchImpl: async () => jsonResponse({ ok: false, error: secret, token: secret }, status) });
    await assert.rejects(client.login({ email: 'reader@example.com', password: secret }), error => {
      assert.equal(error.name, 'AccountApiError');
      assert.equal(error.status, status);
      assert.equal(error.message.includes(secret), false);
      assert.equal(error.message.includes('https://'), false);
      return true;
    });
  }
  const client = createAccountClient({ baseUrl: 'https://notes.example.com', fetchImpl: async () => { throw new Error('request https://notes.example.com token=' + secret); } });
  await assert.rejects(client.sync(secret, []), error => !error.message.includes(secret) && !error.message.includes('https://'));
});

test('ambiguous and malformed responses do not claim authentication or synchronization succeeded', async () => {
  const missingToken = createAccountClient({ fetchImpl: async () => jsonResponse({ ok: true, user: session.user }) });
  await assert.rejects(missingToken.login({ email: session.user.email, password: 'password1234' }), /Chưa xác nhận/);
  const malformedSync = createAccountClient({ fetchImpl: async () => jsonResponse({ ok: true, records: null }) });
  await assert.rejects(malformedSync.sync(session.token, []), /Chưa đọc được/);
  const badJson = createAccountClient({ fetchImpl: async () => ({ ok: true, status: 200, json: async () => { throw new Error('raw-secret-body'); } }) });
  await assert.rejects(badJson.me(session.token), error => error.name === 'AccountApiError' && !error.message.includes('raw-secret'));
  for (const invalid of [
    { ...session, user: { ...session.user, id: '' } },
    { ...session, user: { ...session.user, id: 'account:outside-scope' } },
    { ...session, user: { ...session.user, email: 'not-an-email' } },
    { ...session, token: 'header\r\ninjection' },
    { ...session, expiresAt: 'not-a-date' },
  ]) {
    const malformed = createAccountClient({ fetchImpl: async () => jsonResponse(invalid) });
    await assert.rejects(malformed.login({ email: session.user.email, password: 'password1234' }), /Chưa xác nhận/);
  }
});

test('slow account requests abort and return a safe local-retention message', async () => {
  let aborted = false;
  const client = createAccountClient({ timeoutMs: 5, fetchImpl: (_url, { signal }) => new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => { aborted = true; reject(new Error('raw internal address')); }, { once: true });
  }) });
  await assert.rejects(client.sync(session.token, []), /phản hồi quá lâu/);
  assert.equal(aborted, true);
});
