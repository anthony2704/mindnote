import { ACCOUNT_API_BASE } from '../config.js';

export class AccountApiError extends Error {
  constructor(message, status = 0) {
    super(message);
    this.name = 'AccountApiError';
    this.status = typeof status === 'number' ? status : Number(status?.status) || 0;
  }
}

function normalizeBaseUrl(value) {
  try {
    const url = new URL(value);
    const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
    if (url.username || url.password || url.search || url.hash ||
        !(url.protocol === 'https:' || url.protocol === 'http:' && loopback)) throw new Error();
    return url.href.replace(/\/+$/, '');
  } catch {
    throw new AccountApiError('Cấu hình dịch vụ đồng bộ chưa hợp lệ. Bạn vẫn có thể lưu ghi chú trên máy.');
  }
}

export function getAccountPermissionOrigin(baseUrl = ACCOUNT_API_BASE) {
  const url = new URL(normalizeBaseUrl(baseUrl));
  // Chrome origin match patterns cover ports implicitly.
  return `${url.protocol}//${url.hostname}/*`;
}

function safeApiError(status, path) {
  let message = 'Chưa thể kết nối dịch vụ đồng bộ. Ghi chú trên máy vẫn được giữ.';
  if (status === 401) message = path === '/v1/auth/login'
    ? 'Email hoặc mật khẩu chưa đúng. Bạn kiểm tra lại nhé.'
    : 'Phiên đăng nhập đã hết hạn. Hãy đăng nhập lại để tiếp tục đồng bộ.';
  else if (status === 409 && path === '/v1/auth/register') message = 'Email này đã có tài khoản. Hãy chuyển sang Đăng nhập.';
  else if (status === 400 || status === 422) message = 'Thông tin chưa hợp lệ. Hãy kiểm tra email, mật khẩu và thử lại.';
  else if (status === 403) message = 'Kết nối đồng bộ chưa được cho phép. Bạn vẫn có thể lưu ghi chú trên máy.';
  else if (status === 413) message = 'Dữ liệu quá lớn để đồng bộ trong một lần. Ghi chú trên máy vẫn được giữ.';
  else if (status === 429) message = 'Bạn đã thử quá nhiều lần. Hãy đợi một chút rồi thử lại.';
  else if (status >= 500) message = 'Dịch vụ đồng bộ đang gặp sự cố. Ghi chú trên máy vẫn được giữ để thử lại sau.';
  return new AccountApiError(message, status);
}

export function createAccountClient({ baseUrl = ACCOUNT_API_BASE, fetchImpl = globalThis.fetch, timeoutMs = 15000 } = {}) {
  const base = normalizeBaseUrl(baseUrl);
  async function call(path, { method = 'POST', token, body } = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 15000);
    try {
      let response;
      try {
        response = await fetchImpl(base + path, {
          method,
          headers: { Accept: 'application/json', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          signal: controller.signal,
          credentials: 'omit', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer',
        });
      } catch {
        throw new AccountApiError(controller.signal.aborted
          ? 'Dịch vụ đồng bộ phản hồi quá lâu. Ghi chú trên máy vẫn được giữ; hãy thử lại sau.'
          : 'Chưa kết nối được dịch vụ đồng bộ. Hãy kiểm tra mạng hoặc thử lại sau; bạn vẫn có thể dùng MindNote trên máy.');
      }
      let payload;
      try { payload = await response.json(); }
      catch { throw safeApiError(response.status, path); }
      if (!response.ok || payload?.ok !== true) throw safeApiError(response.status, path);
      if (path === '/v1/auth/register' || path === '/v1/auth/login') {
        if (!payload.user || typeof payload.user.id !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(payload.user.id) ||
            typeof payload.user.email !== 'string' || payload.user.email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(payload.user.email) ||
            typeof payload.token !== 'string' || !/^[A-Za-z0-9_-]{16,512}$/.test(payload.token) ||
            typeof payload.expiresAt !== 'string' || !Number.isFinite(Date.parse(payload.expiresAt))) {
          throw new AccountApiError('Chưa xác nhận được phiên đăng nhập. Bạn thử lại nhé.');
        }
      }
      if (path === '/v1/sync' && (!Array.isArray(payload.records) || !Array.isArray(payload.conflicts))) {
        throw new AccountApiError('Chưa đọc được kết quả đồng bộ. Ghi chú trên máy vẫn được giữ.');
      }
      return payload;
    } finally { clearTimeout(timer); }
  }
  return {
    register: ({ email, password }) => call('/v1/auth/register', { body: { email, password } }),
    login: ({ email, password }) => call('/v1/auth/login', { body: { email, password } }),
    logout: token => call('/v1/auth/logout', { token }),
    me: token => call('/v1/auth/me', { method: 'GET', token }),
    sync: (token, changes) => call('/v1/sync', { token, body: { changes } }),
  };
}
