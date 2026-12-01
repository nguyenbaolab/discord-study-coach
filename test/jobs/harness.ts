// "Thế giới giả" cho test tích hợp: D1 thật, Discord REST và Claude giả, không có mạng.
import { env } from "cloudflare:workers";
import { DiscordApiError, type DiscordMessage, type DiscordRest } from "../../src/discord";
import type { Env } from "../../src/env";
import { handleGatewayMessage, type GatewayMessage } from "../../src/handlers/gateway-message";
import type { AppDeps } from "../../src/jobs/runtime";
import { runScheduled } from "../../src/jobs/scheduled";
import { fakeFetch, textReply } from "../ai/fake";
import { helsinki } from "../logic/helpers";

export const COACHEE = "111";
export const OWNER = "222";
export const TASKS = "10";
export const CHECKIN = "20";
export const CHAT = "30";
export const WEEKLY = "40";
export const AI_TEXT = "Lời của AI";

export type RestMethod = "send" | "edit" | "pin";

export interface RestCall {
  method: RestMethod;
  channelId: string;
  content: string;
  messageId: string;
}

export function fakeRest(clock: () => Date) {
  const calls: RestCall[] = [];
  const messages = new Map<string, DiscordMessage>();
  const failures: { method: RestMethod; channelId?: string; skip: number }[] = [];
  let nextId = 9000;

  function record(method: RestMethod, channelId: string, content: string, messageId: string): void {
    const index = failures.findIndex(
      (f) => f.method === method && (f.channelId === undefined || f.channelId === channelId),
    );
    const failure = failures[index];
    if (failure) {
      if (failure.skip > 0) failure.skip--;
      else {
        failures.splice(index, 1);
        throw new DiscordApiError(500, method, channelId, null, null, "lỗi giả");
      }
    }
    calls.push({ method, channelId, content, messageId });
  }

  function existing(channelId: string, messageId: string): DiscordMessage {
    const message = messages.get(messageId);
    if (!message || message.channel_id !== channelId) {
      throw new DiscordApiError(404, "PATCH", messageId, 10008, null, "Unknown Message");
    }
    return message;
  }

  const rest: DiscordRest = {
    async sendMessage(channelId, content) {
      const id = String(++nextId);
      record("send", channelId, content, id);
      const message: DiscordMessage = {
        id,
        channel_id: channelId,
        content,
        timestamp: clock().toISOString(),
        pinned: false,
        author: { id: "999", username: "bot", bot: true },
      };
      messages.set(id, message);
      return { ...message };
    },
    async editMessage(channelId, messageId, content) {
      const message = existing(channelId, messageId);
      record("edit", channelId, content, messageId);
      message.content = content;
      return { ...message };
    },
    async pinMessage(channelId, messageId) {
      record("pin", channelId, "", messageId);
      existing(channelId, messageId).pinned = true;
    },
    async getMessage(channelId, messageId) {
      return { ...existing(channelId, messageId) };
    },
  };

  return {
    rest,
    calls,
    messages,
    /** Nội dung các tin đã gửi (không tính sửa, ghim) vào một kênh. */
    sent: (channelId: string): string[] =>
      calls.filter((c) => c.method === "send" && c.channelId === channelId).map((c) => c.content),
    /** Lần gọi khớp kế tiếp (sau `skip` lần) ném lỗi 500. */
    fail(method: RestMethod, channelId?: string, skip = 0): void {
      failures.push({ method, channelId, skip });
    },
  };
}

export function testEnv(overrides: Partial<Env> = {}) {
  const gatewayCalls: string[] = [];
  const gateway = {
    getByName: (name: string) => ({
      fetch: async (url: string): Promise<Response> => {
        gatewayCalls.push(`${name} ${url}`);
        return Response.json({ connected: true });
      },
    }),
  } as unknown as Env["GATEWAY"];
  const value: Env = {
    ...(env as unknown as Env),
    DB: env.DB,
    GATEWAY: gateway,
    GUILD_ID: "1",
    COACHEE_USER_ID: COACHEE,
    OWNER_USER_ID: OWNER,
    CHANNEL_TASKS_ID: TASKS,
    CHANNEL_CHECKIN_ID: CHECKIN,
    CHANNEL_CHAT_ID: CHAT,
    CHANNEL_WEEKLY_ID: WEEKLY,
    TIMEZONE: "Europe/Helsinki",
    DISCORD_BOT_TOKEN: "test-token-not-real",
    ANTHROPIC_API_KEY: "test-key-not-real",
    ...overrides,
  };
  return { env: value, gatewayCalls };
}

export function createWorld(envOverrides: Partial<Env> = {}) {
  const clock = { now: helsinki("2026-12-01", "12:00") };
  /** Câu trả lời của Claude theo thứ tự; hết thì trả `AI_TEXT`. */
  const replies: (() => Response)[] = [];
  const ai = fakeFetch(() => (replies.shift() ?? (() => textReply(AI_TEXT)))());
  const rest = fakeRest(() => clock.now);
  const { env: worldEnv, gatewayCalls } = testEnv(envOverrides);
  const deps: AppDeps = { now: () => clock.now, rest: rest.rest, ai: ai.deps };
  let messageId = 100;

  return {
    env: worldEnv,
    clock,
    rest,
    ai,
    replies,
    gatewayCalls,
    deps,
    at(date: string, time: string): void {
      clock.now = helsinki(date, time);
    },
    /** Một lượt cron vào giờ Helsinki cho trước. */
    async tick(date: string, time: string): Promise<void> {
      clock.now = helsinki(date, time);
      await runScheduled(worldEnv, deps);
    },
    /** Một tin nhắn mới đọc được từ Gateway, gửi vào lúc hiện tại. */
    async say(
      channelId: string,
      content: string,
      overrides: Partial<GatewayMessage> & { from?: string } = {},
    ): Promise<GatewayMessage> {
      const { from = COACHEE, ...fields } = overrides;
      const message: GatewayMessage = {
        id: String(++messageId),
        channel_id: channelId,
        guild_id: "1",
        author: { id: from, username: "u" },
        content,
        type: 0,
        timestamp: clock.now.toISOString(),
        ...fields,
      };
      await handleGatewayMessage(worldEnv, message, deps);
      return message;
    },
  };
}

/** Toàn bộ chữ trong tin `user` đầu tiên của một request gửi Claude. */
export function promptText(request: { messages: { content: unknown }[] }): string {
  const content = request.messages[0]!.content;
  if (typeof content === "string") return content;
  return (content as { text?: string }[]).map((block) => block.text ?? "").join("\n");
}
