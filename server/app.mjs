import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { randomBytes, randomUUID, createHash, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { createNote, safeUrl, UserError } from '../lib/model.js';

const scrypt = promisify(scryptCallback);
const SCRYPT_OPTIONS = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const MAX_BODY_BYTES = 3 * 1024 * 1024;
const DEFAULT_SESSION_TTL = 30 * 24 * 60 * 60 * 1000;
const ID_PATTERN = /^[A-Za-z0-9_-]{1,80}$/;

class ApiError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}

function badInput(message = 'Dữ liệu gửi lên chưa hợp lệ.') {
  return new ApiError(400, 'INVALID_INPUT', message);
}

function validCredentials(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw badInput();
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  const password = typeof body.password === 'string' ? body.password : '';
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw badInput('Hãy nhập địa chỉ email hợp lệ.');
  }
  if (password.length < 10 || password.length > 128) {
    throw badInput('Mật khẩu cần từ 10 đến 128 ký tự.');
  }
  return { email, password };
}

function isoDate(value, fallback) {
  if (value === undefined) return fallback;
  if (typeof value !== 'string' || value.length > 40 || !Number.isFinite(Date.parse(value))) throw badInput('Ngày lưu ghi chú chưa hợp lệ.');
  return new Date(value).toISOString();
}

function publicNote(value, id, now) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw badInput('Ghi chú chưa hợp lệ.');
  if (value.id !== undefined && value.id !== id) throw badInput('Mã ghi chú không khớp.');
  if (typeof value.text !== 'string' ||
    value.title !== undefined && typeof value.title !== 'string' ||
    value.url !== undefined && (typeof value.url !== 'string' || value.url.length > 8192) ||
    value.comment !== undefined && typeof value.comment !== 'string' ||
    value.reviewed !== undefined && typeof value.reviewed !== 'boolean' ||
    value.tags !== undefined && (!Array.isArray(value.tags) || value.tags.some(tag => typeof tag !== 'string'))) {
    throw badInput('Nội dung ghi chú chưa đúng định dạng.');
  }
  let normalized;
  try { normalized = createNote(value, { id, now }); }
  catch (error) { if (error instanceof UserError) throw badInput(error.message); throw error; }
  return {
    id, text: normalized.text, title: normalized.title, url: safeUrl(value.url),
    createdAt: isoDate(value.createdAt, now), updatedAt: isoDate(value.updatedAt, now),
    tags: normalized.tags, comment: normalized.comment, reviewed: Boolean(value.reviewed),
    ...(normalized.content ? { content: normalized.content } : {}), ...(normalized.anchor ? { anchor: normalized.anchor } : {}),
  };
}

function validateChanges(body, now) {
  if (!body || !Array.isArray(body.changes) || body.changes.length > 20) {
    throw badInput('Mỗi lần đồng bộ chỉ nhận tối đa 20 thay đổi.');
  }
  const seen = new Set();
  return body.changes.map(change => {
    if (!change || typeof change !== 'object' || !ID_PATTERN.test(change.id) ||
      typeof change.id !== 'string' || typeof change.mutationId !== 'string' || !ID_PATTERN.test(change.mutationId) ||
      !Number.isSafeInteger(change.revision) || change.revision < 0 || change.revision >= Number.MAX_SAFE_INTEGER ||
      typeof change.deleted !== 'boolean' || seen.has(change.id)) throw badInput('Thay đổi ghi chú chưa hợp lệ hoặc bị lặp.');
    seen.add(change.id);
    return {
      id: change.id, revision: change.revision, mutationId: change.mutationId,
      deleted: change.deleted, note: change.deleted ? null : publicNote(change.note, change.id, now),
    };
  });
}

function readJson(request, maximum = MAX_BODY_BYTES) {
  const contentType = String(request.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
  if (contentType !== 'application/json') {
    request.resume();
    return Promise.reject(new ApiError(415, 'JSON_REQUIRED', 'Yêu cầu cần dùng dữ liệu JSON.'));
  }
  if (Number(request.headers['content-length']) > maximum) {
    request.resume();
    return Promise.reject(new ApiError(413, 'BODY_TOO_LARGE', 'Dữ liệu quá lớn cho một lần đồng bộ.'));
  }
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let settled = false;
    request.on('data', chunk => {
      if (settled) return;
      size += chunk.length;
      if (size > maximum) {
        settled = true; chunks.length = 0;
        reject(new ApiError(413, 'BODY_TOO_LARGE', 'Dữ liệu quá lớn cho một lần đồng bộ.'));
      } else chunks.push(chunk);
    });
    request.on('end', () => {
      if (settled) return;
      settled = true;
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch { reject(badInput('Không đọc được dữ liệu JSON.')); }
    });
    request.on('aborted', () => { if (!settled) { settled = true; reject(badInput('Kết nối đã bị ngắt.')); } });
    request.on('error', () => { if (!settled) { settled = true; reject(badInput('Không đọc được yêu cầu.')); } });
  });
}

function tokenHash(value) { return createHash('sha256').update(value).digest('hex'); }

export function createMindNoteServer({
  dbPath = ':memory:', allowedOrigins,
  now = Date.now, sessionTtlMs = DEFAULT_SESSION_TTL,
  maxAccountBytes = 20 * 1024 * 1024, maxAccountRecords = 10000,
  authRateLimit = 20, authRateWindowMs = 10 * 60 * 1000,
  generalRateLimit = 240, generalRateWindowMs = 60 * 1000,
} = {}) {
  if (dbPath !== ':memory:') mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      password_salt TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions(expires_at);
    CREATE TABLE IF NOT EXISTS notes (
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      note_id TEXT NOT NULL,
      revision INTEGER NOT NULL,
      mutation_id TEXT NOT NULL,
      deleted INTEGER NOT NULL DEFAULT 0,
      note_json TEXT,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (user_id, note_id)
    );
  `);
  const sql = {
    userByEmail: db.prepare('SELECT * FROM users WHERE email = ?'),
    addUser: db.prepare('INSERT INTO users(id,email,password_hash,password_salt,created_at) VALUES(?,?,?,?,?)'),
    addSession: db.prepare('INSERT INTO sessions(token_hash,user_id,expires_at,created_at) VALUES(?,?,?,?)'),
    getSession: db.prepare('SELECT users.id, users.email, sessions.expires_at FROM sessions JOIN users ON users.id = sessions.user_id WHERE token_hash = ?'),
    deleteSession: db.prepare('DELETE FROM sessions WHERE token_hash = ?'),
    cleanSessions: db.prepare('DELETE FROM sessions WHERE expires_at <= ?'),
    getNote: db.prepare('SELECT * FROM notes WHERE user_id = ? AND note_id = ?'),
    getRecords: db.prepare('SELECT * FROM notes WHERE user_id = ? ORDER BY updated_at, note_id'),
    upsert: db.prepare(`INSERT INTO notes(user_id,note_id,revision,mutation_id,deleted,note_json,updated_at) VALUES(?,?,?,?,?,?,?)
      ON CONFLICT(user_id,note_id) DO UPDATE SET revision=excluded.revision,mutation_id=excluded.mutation_id,deleted=excluded.deleted,note_json=excluded.note_json,updated_at=excluded.updated_at`),
    quota: db.prepare('SELECT count(*) AS records, coalesce(sum(length(cast(note_json AS BLOB))),0) AS bytes FROM notes WHERE user_id = ?'),
  };
  const origins = allowedOrigins === undefined ? null : new Set(allowedOrigins);
  const authLimits = new Map(), requestLimits = new Map();
  const dummySalt = randomBytes(16).toString('hex'), dummyHash = randomBytes(64);

  function rateLimit(map, key, limit, windowMs) {
    const instant = now();
    let item = map.get(key);
    if (!item || item.expires <= instant) {
      if (map.size >= 5000 && !map.has(key)) {
        for (const [oldKey, oldItem] of map) if (oldItem.expires <= instant) map.delete(oldKey);
        if (map.size >= 5000) throw new ApiError(429, 'RATE_LIMITED', 'Dịch vụ đang bận. Hãy thử lại sau.');
      }
      item = { count: 0, expires: instant + windowMs }; map.set(key, item);
    }
    item.count++;
    if (item.count > limit) {
      const error = new ApiError(429, 'RATE_LIMITED', 'Bạn thao tác quá nhanh. Hãy thử lại sau ít phút.');
      error.retryAfter = Math.max(1, Math.ceil((item.expires - instant) / 1000));
      throw error;
    }
  }

  function authenticate(request) {
    const match = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(String(request.headers.authorization || ''));
    if (!match) throw new ApiError(401, 'AUTH_REQUIRED', 'Hãy đăng nhập để đồng bộ ghi chú.');
    const hash = tokenHash(match[1]);
    const session = sql.getSession.get(hash);
    if (!session || session.expires_at <= now()) {
      if (session) sql.deleteSession.run(hash);
      throw new ApiError(401, 'SESSION_EXPIRED', 'Phiên đăng nhập đã hết hạn. Hãy đăng nhập lại.');
    }
    return { user: { id: session.id, email: session.email }, hash };
  }

  function newSession(user) {
    const instant = now();
    sql.cleanSessions.run(instant);
    const token = randomBytes(32).toString('base64url');
    const expiry = instant + sessionTtlMs;
    sql.addSession.run(tokenHash(token), user.id, expiry, instant);
    return { ok: true, user: { id: user.id, email: user.email }, token, expiresAt: new Date(expiry).toISOString() };
  }

  function synchronize(user, changes) {
    const conflicts = [];
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const change of changes) {
        const existing = sql.getNote.get(user.id, change.id);
        if (existing?.mutation_id === change.mutationId) continue;
        if ((existing?.revision || 0) !== change.revision) { conflicts.push(change.id); continue; }
        sql.upsert.run(user.id, change.id, change.revision + 1, change.mutationId, change.deleted ? 1 : 0, change.deleted ? null : JSON.stringify(change.note), now());
      }
      const quota = sql.quota.get(user.id);
      if (quota.records > maxAccountRecords || quota.bytes > maxAccountBytes) {
        throw new ApiError(413, 'ACCOUNT_LIMIT', 'Kho ghi chú đã đạt giới hạn lưu trữ. Hãy xuất dữ liệu và dọn bớt ghi chú.');
      }
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
    return {
      ok: true,
      records: sql.getRecords.all(user.id).map(row => ({
        id: row.note_id, revision: row.revision, mutationId: row.mutation_id,
        deleted: Boolean(row.deleted), note: row.note_json ? JSON.parse(row.note_json) : null,
      })),
      conflicts,
    };
  }

  const server = createServer(async (request, response) => {
    response.setHeader('Content-Type', 'application/json; charset=utf-8');
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Vary', 'Origin');
    function json(status, value) {
      if (response.destroyed || response.writableEnded) return;
      response.writeHead(status);
      response.end(JSON.stringify(value));
    }
    try {
      const origin = request.headers.origin;
      if (origin !== undefined) {
        const allowed = origins ? origins.has(origin) : /^chrome-extension:\/\/[a-p]{32}$/.test(origin);
        if (!allowed) throw new ApiError(403, 'ORIGIN_FORBIDDEN', 'Nguồn truy cập chưa được phép.');
        response.setHeader('Access-Control-Allow-Origin', origin);
        response.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
        response.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
        response.setHeader('Access-Control-Max-Age', '600');
      }
      rateLimit(requestLimits, request.socket.remoteAddress || 'unknown', generalRateLimit, generalRateWindowMs);
      if (request.method === 'OPTIONS') { response.writeHead(204); response.end(); return; }
      const pathname = new URL(request.url || '/', 'http://localhost').pathname;
      if (request.method === 'GET' && pathname === '/health') { json(200, { ok: true, service: 'mindnote', version: '0.3.0' }); return; }
      if (pathname === '/v1/auth/register' || pathname === '/v1/auth/login') {
        if (request.method !== 'POST') throw new ApiError(405, 'METHOD_NOT_ALLOWED', 'Thao tác này cần yêu cầu POST.');
        rateLimit(authLimits, request.socket.remoteAddress || 'unknown', authRateLimit, authRateWindowMs);
        const credentials = validCredentials(await readJson(request, 16 * 1024));
        if (pathname === '/v1/auth/register') {
          if (sql.userByEmail.get(credentials.email)) throw new ApiError(409, 'EMAIL_EXISTS', 'Email này đã có tài khoản. Hãy đăng nhập.');
          const salt = randomBytes(16).toString('hex');
          const hash = await scrypt(credentials.password, salt, 64, SCRYPT_OPTIONS);
          const user = { id: randomUUID(), email: credentials.email };
          try { sql.addUser.run(user.id, user.email, hash.toString('hex'), salt, now()); }
          catch (error) {
            if (sql.userByEmail.get(credentials.email)) throw new ApiError(409, 'EMAIL_EXISTS', 'Email này đã có tài khoản. Hãy đăng nhập.');
            throw error;
          }
          json(201, newSession(user)); return;
        }
        const user = sql.userByEmail.get(credentials.email);
        const actual = await scrypt(credentials.password, user?.password_salt || dummySalt, 64, SCRYPT_OPTIONS);
        const expected = user ? Buffer.from(user.password_hash, 'hex') : dummyHash;
        if (!timingSafeEqual(actual, expected) || !user) throw new ApiError(401, 'INVALID_CREDENTIALS', 'Email hoặc mật khẩu chưa đúng.');
        json(200, newSession(user)); return;
      }
      if (pathname === '/v1/auth/me' || pathname === '/v1/auth/logout' || pathname === '/v1/sync') {
        const expectedMethod = pathname === '/v1/auth/me' ? 'GET' : 'POST';
        if (request.method !== expectedMethod) throw new ApiError(405, 'METHOD_NOT_ALLOWED', `Thao tác này cần yêu cầu ${expectedMethod}.`);
        const session = authenticate(request);
        if (pathname === '/v1/auth/me') { json(200, { ok: true, user: session.user }); return; }
        if (pathname === '/v1/auth/logout') { request.resume(); sql.deleteSession.run(session.hash); json(200, { ok: true }); return; }
        const changes = validateChanges(await readJson(request), new Date(now()).toISOString());
        json(200, synchronize(session.user, changes)); return;
      }
      throw new ApiError(404, 'NOT_FOUND', 'Không tìm thấy chức năng này.');
    } catch (error) {
      request.resume();
      const safe = error instanceof ApiError ? error : new ApiError(500, 'INTERNAL_ERROR', 'Dịch vụ chưa thể hoàn tất yêu cầu. Hãy thử lại sau.');
      if (safe.retryAfter) response.setHeader('Retry-After', String(safe.retryAfter));
      json(safe.status, { ok: false, error: safe.message, code: safe.code });
    }
  });
  server.requestTimeout = 15000;
  server.headersTimeout = 10000;
  server.keepAliveTimeout = 5000;
  let closed = false;
  async function close() {
    if (closed) return;
    closed = true;
    if (server.listening) await new Promise((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
      server.closeIdleConnections?.();
    });
    db.close();
  }
  return { server, close, db };
}
