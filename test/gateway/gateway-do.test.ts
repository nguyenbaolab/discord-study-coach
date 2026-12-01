// Chạy Durable Object thật trong workerd; chỉ giả `fetch` ra Discord.
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GatewayStatus } from "../../src/gateway/connection";
import { createMessageForwarder } from "../../src/gateway/forward";
import { userMessage } from "./harness";

interface Discord {
  requests: string[];
  server: WebSocket | null;
  received: { op: number; d: unknown }[];
  closeCode: number | null;
}

/** Discord giả: trả URL ở /gateway/bot và nâng cấp WebSocket bằng `WebSocketPair`. */
function fakeDiscord(botStatus = 200): Discord {
  const discord: Discord = { requests: [], server: null, received: [], closeCode: null };
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = String(input);
    discord.requests.push(url);
    if (url.endsWith("/gateway/bot")) {
      if (botStatus !== 200) return new Response("{}", { status: botStatus });
      return Response.json({
        url: "wss://gateway.example.test",
        session_start_limit: { remaining: 10, reset_after: 0 },
      });
    }
    const [client, server] = Object.values(new WebSocketPair()) as [WebSocket, WebSocket];
    server.accept();
    server.addEventListener("message", (event) => {
      discord.received.push(JSON.parse(event.data as string));
    });
    server.addEventListener("close", (event) => {
      discord.closeCode = event.code;
    });
    discord.server = server;
    server.send(JSON.stringify({ op: 10, d: { heartbeat_interval: 45_000 } }));
    return new Response(null, { status: 101, webSocket: client });
  });
  return discord;
}

let counter = 0;
function newStub() {
  counter += 1;
  return env.GATEWAY.getByName(`gateway-test-${counter}`);
}

async function call(stub: ReturnType<typeof newStub>, path: string): Promise<GatewayStatus> {
  const response = await stub.fetch(`https://gateway${path}`);
  expect(response.status).toBe(200);
  return response.json();
}

beforeEach(() => {
  for (const level of ["log", "warn", "error"] as const) {
    vi.spyOn(console, level).mockImplementation(() => {});
  }
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("GatewayDO", () => {
  it("/status không mở kết nối", async () => {
    const discord = fakeDiscord();
    const status = await call(newStub(), "/status");
    expect(status).toEqual({
      connected: false,
      lastHeartbeatAck: null,
      seq: null,
      reconnectCount: 0,
      phase: "disconnected",
      nextAttemptAt: null,
      halted: null,
    });
    expect(discord.requests).toEqual([]);
  });

  it("đường dẫn lạ trả 404", async () => {
    const response = await newStub().fetch("https://gateway/khác");
    expect(response.status).toBe(404);
  });

  it("/ensure kết nối, identify, nhận READY, lưu phiên và đặt alarm", async () => {
    const discord = fakeDiscord();
    const stub = newStub();
    await call(stub, "/ensure");
    await vi.waitFor(() => expect(discord.received.map((p) => p.op)).toContain(2));
    expect(discord.requests).toEqual([
      "https://discord.com/api/v10/gateway/bot",
      "https://gateway.example.test/?v=10&encoding=json",
    ]);

    // Gửi từ trong object: socket thuộc ngữ cảnh I/O của nó.
    await runInDurableObject(stub, () => {
      discord.server!.send(
        JSON.stringify({
          op: 0,
          t: "READY",
          s: 1,
          d: { session_id: "abc", resume_gateway_url: "wss://resume.example.test" },
        }),
      );
      discord.server!.send(JSON.stringify({ op: 0, t: "MESSAGE_CREATE", s: 2, d: userMessage() }));
    });
    await vi.waitFor(async () => {
      expect(await call(stub, "/status")).toMatchObject({ connected: true, seq: 2 });
    });

    await call(stub, "/ensure");
    expect(discord.requests).toHaveLength(2);
    await runInDurableObject(stub, async (_instance, state) => {
      expect(await state.storage.get("session")).toMatchObject({ sessionId: "abc", seq: 2 });
      expect(await state.storage.getAlarm()).not.toBeNull();
    });

    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(await call(stub, "/status")).toMatchObject({ connected: true, reconnectCount: 0 });

    await runInDurableObject(stub, () => discord.server!.close(4014, "disallowed"));
    await vi.waitFor(async () => {
      expect(await call(stub, "/status")).toMatchObject({
        phase: "halted",
        halted: { code: 4014 },
      });
    });
    await runInDurableObject(stub, async (_instance, state) => {
      expect(await state.storage.getAlarm()).toBeNull();
    });
  });

  it("token sai: /ensure dừng, chỉ force mới thử lại", async () => {
    const discord = fakeDiscord(401);
    const stub = newStub();
    expect(await call(stub, "/ensure")).toMatchObject({ phase: "halted" });
    await call(stub, "/ensure");
    expect(discord.requests).toHaveLength(1);
    await call(stub, "/ensure?force=1");
    expect(discord.requests).toHaveLength(2);
  });
});

describe("createMessageForwarder", () => {
  it.each([
    ["reject", async () => Promise.reject(new Error("x"))],
    [
      "throw đồng bộ",
      () => {
        throw new Error("x");
      },
    ],
  ])("nuốt lỗi handler (%s) và chạy qua waitUntil", async (_name, handler) => {
    const pending: Promise<unknown>[] = [];
    // Giữ tham chiếu spy: đọc lại `console.error` trong workerd trả về hàm bound.
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const forward = createMessageForwarder(
      env,
      { waitUntil: (promise) => pending.push(promise) },
      handler as () => Promise<void>,
    );
    expect(() => forward(userMessage())).not.toThrow();
    expect(pending).toHaveLength(1);
    await expect(pending[0]).resolves.toBeUndefined();
    expect(logged).toHaveBeenCalledOnce();
  });
});
