import { describe, expect, it } from "vitest";
import { initialMachineState, transition } from "../../src/gateway/machine";
import {
  BACKOFF_MAX_MS,
  backoffDelayMs,
  chooseHandshake,
  classifyCloseCode,
  EMPTY_SESSION,
  retryDelayMs,
} from "../../src/gateway/policy";
import {
  buildGatewayUrl,
  INTENTS,
  parsePayload,
  toUserMessage,
} from "../../src/gateway/protocol";
import { GUILD, userMessage } from "./harness";

describe("protocol", () => {
  it("xin đúng intents GUILDS, GUILD_MESSAGES, MESSAGE_CONTENT", () => {
    expect(INTENTS).toBe(33281);
  });

  it("đọc payload và loại frame không hợp lệ", () => {
    expect(parsePayload('{"op":0,"d":{"a":1},"s":3,"t":"X"}')).toEqual({
      op: 0,
      d: { a: 1 },
      s: 3,
      t: "X",
    });
    expect(parsePayload('{"op":11}')).toEqual({ op: 11, d: null, s: null, t: null });
    for (const bad of ["", "{", "[]", "null", '{"d":1}', 5, new ArrayBuffer(1)]) {
      expect(parsePayload(bad)).toBeNull();
    }
  });

  it("giữ nguyên các trường gốc của tin nhắn", () => {
    const raw = userMessage({ type: 19, attachments: [] });
    expect(toUserMessage(raw, GUILD)).toBe(raw);
  });

  it("loại tin thiếu trường", () => {
    for (const bad of [
      null,
      userMessage({ author: undefined }),
      userMessage({ content: undefined }),
      userMessage({ id: 1 }),
      userMessage({ author: { id: "u1" } }),
    ]) {
      expect(toUserMessage(bad, GUILD)).toBeNull();
    }
  });

  it("dựng URL kết nối", () => {
    expect(buildGatewayUrl("wss://gateway.discord.gg")).toBe(
      "https://gateway.discord.gg/?v=10&encoding=json",
    );
  });
});

describe("policy", () => {
  it("backoff nằm trong [cap/2, cap] và có trần", () => {
    expect(backoffDelayMs(1, () => 0)).toBe(500);
    expect(backoffDelayMs(1, () => 0.999)).toBeLessThanOrEqual(1_000);
    expect(backoffDelayMs(4, () => 0)).toBe(4_000);
    expect(backoffDelayMs(1_000, () => 0)).toBe(BACKOFF_MAX_MS / 2);
    expect(backoffDelayMs(1_000, () => 0.999)).toBeLessThanOrEqual(BACKOFF_MAX_MS);
  });

  it("retryDelayMs", () => {
    const random = () => 0;
    expect(retryDelayMs("immediate", 1, random)).toBe(0);
    expect(retryDelayMs("immediate", 3, random)).toBe(2_000);
    expect(retryDelayMs({ atLeastMs: 3_000 }, 1, random)).toBe(3_000);
    expect(retryDelayMs({ atLeastMs: 3_000 }, 6, random)).toBe(16_000);
  });

  it("chỉ resume khi đủ session_id, URL và seq", () => {
    const full = { sessionId: "s", resumeUrl: "wss://r", seq: 0 };
    expect(chooseHandshake(full).type).toBe("resume");
    for (const missing of ["sessionId", "resumeUrl", "seq"] as const) {
      expect(chooseHandshake({ ...full, [missing]: null }).type).toBe("identify");
    }
  });

  it("phân loại mã đóng", () => {
    expect(classifyCloseCode(1006)).toBe("resume");
    expect(classifyCloseCode(4009)).toBe("identify");
    expect(classifyCloseCode(4014)).toBe("fatal");
  });
});

describe("machine", () => {
  const context = { token: "t", guildId: GUILD, random: () => 0.25 };

  it("HELLO đặt heartbeat đầu có jitter và IDENTIFY", () => {
    const { state, effects } = transition(
      initialMachineState(EMPTY_SESSION),
      { type: "payload", payload: { op: 10, d: { heartbeat_interval: 1_000 }, s: null, t: null } },
      context,
    );
    expect(state.phase).toBe("authenticating");
    expect(effects.map((effect) => effect.type)).toEqual(["schedule_heartbeat", "send"]);
    expect(effects[0]).toEqual({ type: "schedule_heartbeat", delayMs: 250 });
  });

  it("HELLO hỏng thì ngắt", () => {
    const { effects } = transition(
      initialMachineState(EMPTY_SESSION),
      { type: "payload", payload: { op: 10, d: {}, s: null, t: null } },
      context,
    );
    expect(effects).toMatchObject([{ type: "disconnect" }]);
  });

  it("không đổi object session khi payload không mang seq", () => {
    const start = initialMachineState(EMPTY_SESSION);
    const { state } = transition(
      start,
      { type: "payload", payload: { op: 11, d: null, s: null, t: null } },
      context,
    );
    expect(state.session).toBe(start.session);
  });
});
