import assert from "node:assert/strict";
import test from "node:test";
import {
  TelegramDeliveryError,
  validateTelegramConfig,
  formatTelegramMessages,
  sendTelegramNote,
  sendTelegramTest,
  getTelegramChats,
} from "../lib/telegram.js";

const config = { botToken: "123456:TEST_ONLY_NOT_A_REAL_TOKEN_1234567890", chatId: "-1001234567890" };
const success = (messageId = 42) => ({
  ok: true,
  status: 200,
  json: async () => ({ ok: true, result: { message_id: messageId } }),
});

test("normalizes configuration and rejects unsafe input without echoing it", () => {
  assert.deepEqual(validateTelegramConfig({ botToken: ` ${config.botToken} `, chatId: " @my_channel " }), {
    botToken: config.botToken, chatId: "@my_channel",
  });
  assert.equal(validateTelegramConfig({ ...config, chatId: 123456 }).chatId, "123456");
  for (const invalid of [null, {}, { ...config, botToken: "unsafe/bot-token?secret" }, { ...config, chatId: "../private" }]) {
    assert.throws(() => validateTelegramConfig(invalid), (error) => {
      assert.ok(error instanceof TelegramDeliveryError);
      assert.doesNotMatch(error.message, /unsafe\/bot-token|private|TEST_ONLY/);
      return true;
    });
  }
});

test("formats plain text with source, comment, tags and rejects unsafe source URLs", () => {
  const messages = formatTelegramMessages({
    text: "Một đoạn <b>nguyên bản</b>", title: "Bài viết", url: "https://example.com/article",
    comment: "Đọc lại sau", tags: ["học tập", "ý tưởng"],
  });
  assert.equal(messages.length, 1);
  assert.match(messages[0], /<b>nguyên bản<\/b>/);
  assert.match(messages[0], /Nguồn: Bài viết\nhttps:\/\/example.com\/article/);
  assert.match(messages[0], /Ghi chú: Đọc lại sau/);
  assert.match(messages[0], /Nhãn: học tập, ý tưởng/);
  assert.equal(formatTelegramMessages({ text: "Nội dung", url: "javascript:alert(1)" }).join(""), "Nội dung");
  assert.throws(() => formatTelegramMessages({ text: "  " }), TelegramDeliveryError);
});

test("splits long Unicode text losslessly within Telegram limit without broken surrogate pairs", () => {
  const text = "A".repeat(4095) + "📝" + "Tiếng Việt 🌿\n".repeat(1000);
  const messages = formatTelegramMessages({ text });
  assert.ok(messages.length > 2);
  assert.equal(messages.join(""), text.trim());
  for (const message of messages) {
    assert.ok(message.length <= 4096 && message.length > 0);
    assert.doesNotMatch(message, /^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/);
  }
});

test("sends chunks serially as plain text and returns delivered message IDs", async () => {
  const calls = [];
  let active = 0;
  const note = { text: "📝".repeat(3000), title: "Nguồn", url: "https://example.com/" };
  const result = await sendTelegramNote(note, config, { fetchImpl: async (url, request) => {
    assert.equal(active, 0);
    active += 1;
    calls.push({ url, request });
    await Promise.resolve();
    active -= 1;
    return success(calls.length);
  } });
  assert.deepEqual(result.messageIds, [1, 2]);
  assert.equal(result.deliveredChunks, 2);
  assert.ok(!Number.isNaN(Date.parse(result.sentAt)));
  assert.equal(calls.map(({ request }) => JSON.parse(request.body).text).join(""), formatTelegramMessages(note).join(""));
  for (const { url, request } of calls) {
    assert.equal(url, `https://api.telegram.org/bot${config.botToken}/sendMessage`);
    assert.equal(request.method, "POST");
    assert.equal(request.redirect, "error");
    assert.equal(request.credentials, "omit");
    const body = JSON.parse(request.body);
    assert.equal(body.chat_id, config.chatId);
    assert.equal(body.link_preview_options.is_disabled, true);
    assert.equal(body.parse_mode, undefined);
  }
});

test("sanitizes API and network errors, including when a raw error contains the token", async () => {
  for (const fetchImpl of [
    async () => { throw new Error(`network: https://api.telegram.org/bot${config.botToken}/sendMessage`); },
    async () => ({ ok: false, status: 401, json: async () => ({ ok: false, error_code: 401, description: config.botToken }) }),
  ]) {
    await assert.rejects(sendTelegramNote({ text: "Ghi chú" }, config, { fetchImpl }), (error) => {
      assert.ok(error instanceof TelegramDeliveryError);
      assert.ok(!JSON.stringify(error).includes(config.botToken));
      assert.ok(!error.stack.includes(config.botToken));
      assert.doesNotMatch(error.message, /https:\/\/api\.telegram\.org/);
      return true;
    });
  }
});

test("preserves rate limit retry time without automatically retrying", async () => {
  let calls = 0;
  await assert.rejects(sendTelegramNote({ text: "Ghi chú" }, config, {
    fetchImpl: async () => {
      calls += 1;
      return { ok: false, status: 429, json: async () => ({ ok: false, error_code: 429, parameters: { retry_after: 17 } }) };
    },
  }), (error) => {
    assert.equal(error.retryable, true);
    assert.equal(error.retryAfterSeconds, 17);
    assert.equal(error.deliveredChunks, 0);
    assert.equal(error.totalChunks, 1);
    return true;
  });
  assert.equal(calls, 1);
});

test("marks partial delivery to prevent automatic duplicate sends", async () => {
  let calls = 0;
  await assert.rejects(sendTelegramNote({ text: "x".repeat(9000) }, config, {
    fetchImpl: async () => {
      calls += 1;
      if (calls === 1) return success(1);
      return { ok: false, status: 503, json: async () => ({ ok: false, error_code: 503 }) };
    },
  }), (error) => {
    assert.equal(error.retryable, false);
    assert.equal(error.deliveredChunks, 1);
    assert.equal(error.totalChunks, 3);
    assert.match(error.message, /1\/3/);
    assert.match(error.message, /trùng/);
    return true;
  });
  assert.equal(calls, 2);
});

test("aborts timed out requests and reports a safe retryable error", async () => {
  await assert.rejects(sendTelegramNote({ text: "Ghi chú" }, config, {
    timeoutMs: 5,
    fetchImpl: async (_url, { signal }) => new Promise((_resolve, reject) => {
      signal.addEventListener("abort", () => reject(new Error(config.botToken)), { once: true });
    }),
  }), (error) => {
    assert.equal(error.retryable, true);
    assert.match(error.message, /quá lâu/);
    assert.ok(!error.message.includes(config.botToken));
    return true;
  });
});

test("does not auto-retry an ambiguous success confirmation", async () => {
  await assert.rejects(sendTelegramNote({ text: "Ghi chú" }, config, {
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => { throw new Error("invalid JSON"); } }),
  }), (error) => {
    assert.equal(error.retryable, false);
    assert.match(error.message, /kiểm tra cuộc trò chuyện/);
    return true;
  });
});

test("test delivery sends exactly one intentional setup message", async () => {
  const bodies = [];
  const result = await sendTelegramTest(config, { fetchImpl: async (_url, request) => {
    bodies.push(JSON.parse(request.body));
    return success(7);
  } });
  assert.equal(bodies.length, 1);
  assert.match(bodies[0].text, /Kết nối MindNote thành công/);
  assert.deepEqual(result.messageIds, [7]);
});

test('discovers unique chats while preserving private names and latest titles', async () => {
  const calls = [];
  const chats = await getTelegramChats({ botToken: config.botToken }, {
    fetchImpl: async (url, request) => {
      calls.push({ url, request });
      return {
        ok: true, status: 200,
        json: async () => ({ ok: true, result: [
          { message: { chat: { id: 123, type: 'private', first_name: 'An', last_name: 'Nguyễn', username: 'annguyen' } } },
          { channel_post: { chat: { id: -10055, type: 'channel', title: 'Tên cũ' } } },
          { my_chat_member: { chat: { id: -10055, type: 'channel', title: 'Ghi chú của tôi' } } },
          { edited_message: { chat: { id: -99, type: 'supergroup', title: 'Nhóm học tập' } } },
          { callback_query: { message: { chat: { id: 456, type: 'private', username: 'another_person' } } } },
          { message: { chat: { id: 789, type: 'private' } } },
          null,
          { message: { chat: { id: 'not-a-chat-id', title: 'Không hợp lệ' } } },
        ] }),
      };
    },
  });
  assert.deepEqual(chats, [
    { id: '123', type: 'private', title: 'An Nguyễn' },
    { id: '-10055', type: 'channel', title: 'Ghi chú của tôi' },
    { id: '-99', type: 'supergroup', title: 'Nhóm học tập' },
    { id: '456', type: 'private', title: '@another_person' },
    { id: '789', type: 'private', title: '789' },
  ]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, `https://api.telegram.org/bot${config.botToken}/getUpdates`);
  assert.equal(calls[0].request.method, 'POST');
  // No offset means updates stay unconfirmed. Omit allowed_updates to retain bot subscriptions.
  assert.deepEqual(JSON.parse(calls[0].request.body), { limit: 100, timeout: 0 });
});

test('chat discovery handles empty updates and rejects invalid tokens before networking', async () => {
  let requests = 0;
  const options = { fetchImpl: async () => {
    requests += 1;
    return { ok: true, status: 200, json: async () => ({ ok: true, result: [] }) };
  } };
  assert.deepEqual(await getTelegramChats({ botToken: config.botToken }, options), []);
  await assert.rejects(getTelegramChats({ botToken: 'invalid-token' }, options), TelegramDeliveryError);
  assert.equal(requests, 1);
});

test('chat discovery explains webhook conflicts without changing webhook settings or exposing tokens', async () => {
  const calls = [];
  await assert.rejects(getTelegramChats({ botToken: config.botToken }, {
    fetchImpl: async (url) => {
      calls.push(url);
      return {
        ok: false, status: 409,
        json: async () => ({ ok: false, error_code: 409, description: `Webhook conflict at bot${config.botToken}` }),
      };
    },
  }), (error) => {
    assert.match(error.message, /webhook/);
    assert.match(error.message, /thủ công/);
    assert.equal(error.retryable, false);
    assert.ok(!error.message.includes(config.botToken));
    return true;
  });
  assert.equal(calls.length, 1);
  assert.ok(calls.every(url => url.endsWith('/getUpdates')));
});

test('chat discovery rejects malformed updates and sanitizes network errors', async () => {
  for (const fetchImpl of [
    async () => ({ ok: true, status: 200, json: async () => ({ ok: true, result: { unexpected: config.botToken } }) }),
    async () => { throw new Error(`Network error from bot${config.botToken}/getUpdates`); },
  ]) {
    await assert.rejects(getTelegramChats({ botToken: config.botToken }, { fetchImpl }), (error) => {
      assert.ok(error instanceof TelegramDeliveryError);
      assert.ok(!error.message.includes(config.botToken));
      assert.ok(!error.stack.includes(config.botToken));
      return true;
    });
  }
});
