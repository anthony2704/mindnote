const TELEGRAM_MESSAGE_LIMIT = 4096;
const DEFAULT_TIMEOUT_MS = 15_000;

/** Errors are deliberately safe to persist or show in the extension UI. */
export class TelegramDeliveryError extends Error {
  constructor(message, {
    retryable = false,
    retryAfterSeconds = null,
    deliveredChunks = 0,
    totalChunks = 0,
  } = {}) {
    super(message);
    this.name = "TelegramDeliveryError";
    this.retryable = retryable;
    this.retryAfterSeconds = retryAfterSeconds;
    this.deliveredChunks = deliveredChunks;
    this.totalChunks = totalChunks;
  }
}

export function validateTelegramConfig(config = {}) {
  const botToken = typeof config?.botToken === "string" ? config.botToken.trim() : "";
  const chatId = typeof config?.chatId === "string"
    ? config.chatId.trim()
    : Number.isSafeInteger(config?.chatId) ? String(config.chatId) : "";

  if (!/^\d{5,20}:[A-Za-z0-9_-]{20,200}$/.test(botToken)) {
    throw new TelegramDeliveryError("Bot token chưa đúng định dạng. Hãy kiểm tra token do BotFather cung cấp.");
  }

  if (!/^-?\d{1,20}$/.test(chatId) && !/^@[A-Za-z][A-Za-z0-9_]{4,31}$/.test(chatId)) {
    throw new TelegramDeliveryError("Chat ID chưa đúng định dạng. Hãy nhập ID cuộc trò chuyện hoặc @tên_kênh.");
  }

  return { botToken, chatId };
}

function safeSourceUrl(value) {
  if (typeof value !== "string") return "";
  try {
    const url = new URL(value);
    return ["http:", "https:"].includes(url.protocol) ? url.href : "";
  } catch {
    return "";
  }
}

function splitMessage(text) {
  const messages = [];
  let start = 0;
  while (start < text.length) {
    let end = Math.min(start + TELEGRAM_MESSAGE_LIMIT, text.length);
    // A UTF-16 character pair must travel in the same message.
    if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1]) && /[\uDC00-\uDFFF]/.test(text[end])) {
      end -= 1;
    }
    if (end < text.length) {
      const paragraphBreak = text.lastIndexOf("\n", end - 1);
      if (paragraphBreak >= start + TELEGRAM_MESSAGE_LIMIT * 0.7) {
        end = paragraphBreak + 1;
      }
    }
    messages.push(text.slice(start, end));
    start = end;
  }
  return messages;
}

export function formatTelegramMessages(note) {
  if (typeof note?.text !== "string" || !note.text.trim()) {
    throw new TelegramDeliveryError("Ghi chú chưa có nội dung để gửi.");
  }

  const parts = [note.text.trim()];
  const title = typeof note.title === "string" ? note.title.trim() : "";
  const url = safeSourceUrl(note.url);
  if (title || url) {
    parts.push([title ? `Nguồn: ${title}` : "Nguồn:", url].filter(Boolean).join("\n"));
  }
  if (typeof note.comment === "string" && note.comment.trim()) {
    parts.push(`Ghi chú: ${note.comment.trim()}`);
  }
  const tags = Array.isArray(note.tags)
    ? note.tags.filter((tag) => typeof tag === "string" && tag.trim()).map((tag) => tag.trim())
    : [];
  if (tags.length) parts.push(`Nhãn: ${tags.join(", ")}`);

  return splitMessage(parts.join("\n\n"));
}

function apiError(status, payload) {
  const errorCode = Number.isInteger(payload?.error_code) ? payload.error_code : status;
  if (errorCode === 429) {
    const retryAfter = payload?.parameters?.retry_after;
    const retryAfterSeconds = Number.isSafeInteger(retryAfter) && retryAfter > 0 ? retryAfter : null;
    return new TelegramDeliveryError(
      retryAfterSeconds
        ? `Telegram đang giới hạn tốc độ. Hãy thử lại sau ${retryAfterSeconds} giây.`
        : "Telegram đang giới hạn tốc độ. Hãy thử lại sau.",
      { retryable: true, retryAfterSeconds },
    );
  }
  if (errorCode >= 500 && errorCode <= 599) {
    return new TelegramDeliveryError("Telegram đang gặp sự cố. Hãy thử lại sau.", { retryable: true });
  }
  if (errorCode === 401) {
    return new TelegramDeliveryError("Bot token không hợp lệ hoặc đã bị thu hồi.");
  }
  if (errorCode === 403) {
    return new TelegramDeliveryError("Bot chưa được phép gửi tin. Hãy bấm Start với bot hoặc cấp quyền gửi vào nhóm/kênh.");
  }
  if (errorCode === 400) {
    return new TelegramDeliveryError("Không thể gửi đến cuộc trò chuyện này. Hãy kiểm tra Chat ID và bấm Start với bot.");
  }
  if (errorCode === 409) {
    return new TelegramDeliveryError("Bot đang dùng webhook hoặc một kết nối nhận tin khác. Hãy nhập Chat ID thủ công; MindNote không thay đổi cấu hình bot.");
  }
  return new TelegramDeliveryError("Không thể gửi sang Telegram. Hãy kiểm tra cấu hình và thử lại.");
}

function requestOptions(options = {}) {
  return {
    fetchImpl: options.fetchImpl ?? globalThis.fetch,
    timeoutMs: Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
      ? options.timeoutMs : DEFAULT_TIMEOUT_MS,
  };
}

async function telegramRequest(method, body, config, { fetchImpl, timeoutMs }) {
  if (typeof fetchImpl !== "function") {
    throw new TelegramDeliveryError("Trình duyệt chưa hỗ trợ gửi Telegram.");
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    let response;
    try {
      response = await fetchImpl(`https://api.telegram.org/bot${config.botToken}/${method}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: controller.signal,
        credentials: "omit",
        redirect: "error",
        referrerPolicy: "no-referrer",
      });
    } catch {
      throw new TelegramDeliveryError(
        controller.signal.aborted
          ? "Telegram phản hồi quá lâu. Hãy kiểm tra kết nối trước khi gửi lại."
          : "Chưa kết nối được Telegram. Hãy kiểm tra mạng trước khi gửi lại.",
        { retryable: true },
      );
    }

    let payload;
    try {
      payload = await response.json();
    } catch {
      if (!response.ok) throw apiError(response.status, null);
      // The request may have succeeded: do not automatically resend it.
      throw new TelegramDeliveryError(method === 'sendMessage'
        ? "Không đọc được xác nhận từ Telegram. Hãy kiểm tra cuộc trò chuyện trước khi gửi lại."
        : "Không đọc được danh sách cuộc trò chuyện từ Telegram. Hãy thử lại sau.");
    }
    if (!response.ok || payload?.ok !== true) throw apiError(response.status, payload);
    return payload.result;
  } finally {
    clearTimeout(timer);
  }
}

async function sendMessage(text, config, options) {
  const result = await telegramRequest('sendMessage', {
    chat_id: config.chatId,
    text,
    link_preview_options: { is_disabled: true },
  }, config, options);
  if (!Number.isSafeInteger(result?.message_id)) {
    throw new TelegramDeliveryError("Telegram chưa xác nhận mã tin nhắn. Hãy kiểm tra cuộc trò chuyện trước khi gửi lại.");
  }
  return result.message_id;
}

async function sendMessages(messages, rawConfig, options = {}) {
  const config = validateTelegramConfig(rawConfig);
  const resolvedOptions = requestOptions(options);
  const messageIds = [];
  for (const message of messages) {
    try {
      messageIds.push(await sendMessage(message, config, resolvedOptions));
    } catch (error) {
      const safeError = error instanceof TelegramDeliveryError
        ? error : new TelegramDeliveryError("Không thể gửi sang Telegram. Hãy thử lại sau.");
      if (messageIds.length) {
        throw new TelegramDeliveryError(
          `${safeError.message} Đã gửi ${messageIds.length}/${messages.length} phần; gửi lại có thể tạo nội dung trùng.`,
          {
            retryable: false,
            retryAfterSeconds: safeError.retryAfterSeconds,
            deliveredChunks: messageIds.length,
            totalChunks: messages.length,
          },
        );
      }
      safeError.deliveredChunks = 0;
      safeError.totalChunks = messages.length;
      throw safeError;
    }
  }
  return { messageIds, deliveredChunks: messageIds.length, sentAt: new Date().toISOString() };
}

export async function sendTelegramNote(note, config, options = {}) {
  return sendMessages(formatTelegramMessages(note), config, options);
}

export async function sendTelegramTest(config, options = {}) {
  return sendMessages([
    "Kết nối MindNote thành công. Những đoạn văn bạn chọn lưu và gửi sẽ xuất hiện tại đây.",
  ], config, options);
}

function identifyChat(chat) {
  if (!chat || typeof chat !== 'object') return null;
  const id = Number.isSafeInteger(chat.id) ? String(chat.id)
    : typeof chat.id === 'string' && /^-?\d{1,20}$/.test(chat.id) ? chat.id : '';
  if (!id) return null;
  const name = [chat.first_name, chat.last_name]
    .filter(value => typeof value === 'string' && value.trim())
    .map(value => value.trim()).join(' ');
  const title = typeof chat.title === 'string' && chat.title.trim() ? chat.title.trim()
    : name || (typeof chat.username === 'string' && chat.username.trim() ? `@${chat.username.trim()}` : id);
  return { id, title, type: typeof chat.type === 'string' ? chat.type : 'unknown' };
}

/** Reads available updates without confirming them or changing bot subscriptions. */
export async function getTelegramChats(rawConfig, options = {}) {
  const config = validateTelegramConfig({ botToken: rawConfig?.botToken, chatId: '1' });
  const updates = await telegramRequest('getUpdates', { limit: 100, timeout: 0 }, config, requestOptions(options));
  if (!Array.isArray(updates)) {
    throw new TelegramDeliveryError('Telegram trả về danh sách cuộc trò chuyện không hợp lệ. Hãy thử lại sau.');
  }
  const chats = new Map();
  const updateKinds = [
    'message', 'edited_message', 'channel_post', 'edited_channel_post',
    'business_message', 'edited_business_message', 'deleted_business_messages',
    'my_chat_member', 'chat_member', 'chat_join_request', 'message_reaction', 'message_reaction_count',
  ];
  for (const update of updates) {
    for (const candidate of [
      ...updateKinds.map(kind => update?.[kind]?.chat),
      update?.callback_query?.message?.chat,
    ]) {
      const chat = identifyChat(candidate);
      if (chat) chats.set(chat.id, chat);
    }
  }
  return [...chats.values()];
}
