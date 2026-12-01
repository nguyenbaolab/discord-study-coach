// Điểm vào của Worker: route HTTP, nối slash command và cron.
import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTask, getSetting } from "../../src/db";
import worker from "../../src/index";
import { BOARD_MESSAGE_KEY } from "../../src/jobs/board";
import { addDays, localDateOf } from "../../src/logic";
import { createSigner, taskCommand } from "../discord/helpers";
import { TASKS, testEnv } from "./harness";

afterEach(() => {
  vi.restoreAllMocks();
});

type IncomingRequest = Parameters<typeof worker.fetch>[0];

async function call(path: string, init: RequestInit = {}, workerEnv = testEnv().env) {
  const ctx = createExecutionContext();
  const request = new Request(`https://worker.test${path}`, init) as IncomingRequest;
  const response = await worker.fetch(request, workerEnv, ctx);
  await waitOnExecutionContext(ctx);
  return response;
}

async function signedClient() {
  const signer = await createSigner();
  const { env: workerEnv } = testEnv({ DISCORD_PUBLIC_KEY: signer.publicKey });
  return async (payload: unknown) => {
    const body = JSON.stringify(payload);
    const timestamp = "1700000000";
    return call(
      "/interactions",
      {
        method: "POST",
        headers: {
          "X-Signature-Ed25519": await signer.sign(timestamp, body),
          "X-Signature-Timestamp": timestamp,
        },
        body,
      },
      workerEnv,
    );
  };
}

describe("fetch", () => {
  it("GET /health", async () => {
    const response = await call("/health");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
  });

  it("trả 404 cho đường dẫn khác, kể cả /ensure", async () => {
    for (const path of ["/", "/ensure", "/ensure?force=1", "/__admin"]) {
      expect((await call(path, { method: "POST" })).status).toBe(404);
      expect((await call(path)).status).toBe(404);
    }
  });

  it("/interactions kiểm chữ ký và chỉ nhận POST", async () => {
    expect((await call("/interactions")).status).toBe(405);
    expect((await call("/interactions", { method: "POST", body: "{}" })).status).toBe(401);
    const send = await signedClient();
    expect(await (await send({ type: 1 })).json()).toEqual({ type: 1 });
  });

  it("GET /status đọc trạng thái Durable Object mà không mở kết nối", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const response = await call("/status", {}, { ...testEnv().env, GATEWAY: env.GATEWAY });
    expect(await response.json()).toMatchObject({ connected: false, phase: "disconnected" });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("/task next dùng hàm xếp hạng, không gọi mạng", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    // Thứ tự theo hạn đưa việc ngắn lên trước; hàm xếp hạng đưa việc sát giờ lên trước.
    const today = localDateOf(new Date());
    await createTask(env.DB, { title: "Việc ngắn", dueDate: addDays(today, 3), estimateMinutes: 60 });
    await createTask(env.DB, {
      title: "Việc rất dài",
      dueDate: addDays(today, 4),
      estimateMinutes: 10_000,
    });
    const send = await signedClient();
    const content = async (sub: string) =>
      (await (await send(taskCommand(sub))).json<{ data: { content: string } }>()).data.content;

    const list = await content("list");
    expect(list.indexOf("Việc ngắn")).toBeLessThan(list.indexOf("Việc rất dài"));
    const next = await content("next");
    expect(next.indexOf("Việc rất dài")).toBeGreaterThan(-1);
    expect(next.indexOf("Việc rất dài")).toBeLessThan(next.indexOf("Việc ngắn"));
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("/task add cập nhật bảng việc ghim qua Discord REST", async () => {
    const requests: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      requests.push(`${init?.method} ${url.replace("https://discord.com/api/v10", "")}`);
      if (init?.method === "PUT") return new Response(null, { status: 204 });
      return Response.json({
        id: "555",
        channel_id: TASKS,
        content: "bảng",
        timestamp: new Date().toISOString(),
        pinned: false,
        author: { id: "999", username: "bot", bot: true },
      });
    });
    const send = await signedClient();

    await send(taskCommand("add", { title: "Viết đề cương" }));

    expect(requests).toEqual([
      `POST /channels/${TASKS}/messages`,
      `PUT /channels/${TASKS}/messages/pins/555`,
    ]);
    expect(await getSetting(env.DB, BOARD_MESSAGE_KEY)).toBe("555");
  });
});

describe("scheduled", () => {
  it("gọi /ensure của Gateway mỗi lượt", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    // Giờ thật có thể trùng lúc check-in: chặn mọi lời gọi mạng.
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response("{}", { status: 403 }));
    const { env: workerEnv, gatewayCalls } = testEnv();
    const controller = { scheduledTime: Date.now(), cron: "*/5 * * * *", noRetry: () => {} };

    await worker.scheduled(controller, workerEnv, createExecutionContext());

    expect(gatewayCalls).toEqual(["gateway https://gateway/ensure"]);
  });
});
