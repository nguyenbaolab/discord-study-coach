import { describe, expect, it, vi } from "vitest";
import { createDiscordRest, DiscordApiError, type RestOptions } from "../../src/discord";

const MESSAGE = { id: "2", channel_id: "1", content: "hi" };
const env = { DISCORD_BOT_TOKEN: "test-token" };

function setup(responses: (() => Response)[], options: RestOptions = {}) {
  let next = 0;
  const fetch = vi.fn(async (_url: string, _init: RequestInit) =>
    responses[Math.min(next++, responses.length - 1)]!(),
  );
  const sleep = vi.fn(async (_ms: number) => {});
  return { fetch, sleep, rest: createDiscordRest(env, { fetch, sleep, ...options }) };
}

const ok = () => Response.json(MESSAGE);
const limited = (retryAfter: number) => () =>
  Response.json({ message: "You are being rate limited.", retry_after: retryAfter }, { status: 429 });

describe("createDiscordRest", () => {
  it("calls the v10 routes with the bot token", async () => {
    const { fetch, rest } = setup([ok, ok, () => new Response(null, { status: 204 }), ok]);
    expect(await rest.sendMessage("1", "hi")).toEqual(MESSAGE);
    await rest.editMessage("1", "2", "new");
    await rest.pinMessage("1", "2");
    expect(await rest.getMessage("1", "2")).toEqual(MESSAGE);

    const base = "https://discord.com/api/v10/channels/1/messages";
    expect(fetch.mock.calls.map(([url, init]) => [init.method, url])).toEqual([
      ["POST", base],
      ["PATCH", `${base}/2`],
      ["PUT", `${base}/pins/2`],
      ["GET", `${base}/2`],
    ]);
    for (const [, init] of fetch.mock.calls) {
      expect(init.headers).toMatchObject({ Authorization: "Bot test-token" });
    }
    expect(JSON.parse(fetch.mock.calls[0]![1].body as string)).toEqual({
      content: "hi",
      allowed_mentions: { parse: [] },
    });
  });

  it("truncates long content and allows chosen mentions", async () => {
    const { fetch, rest } = setup([ok]);
    await rest.sendMessage("1", "a".repeat(2500), { allowedMentions: { users: ["5"] } });
    const body = JSON.parse(fetch.mock.calls[0]![1].body as string);
    expect(body.content).toHaveLength(2000);
    expect(body.allowed_mentions).toEqual({ users: ["5"] });
  });

  it("waits retry_after and retries on 429", async () => {
    const { fetch, sleep, rest } = setup([limited(1.5), ok]);
    expect(await rest.sendMessage("1", "hi")).toEqual(MESSAGE);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledExactlyOnceWith(1500);
  });

  it("falls back to the Retry-After header", async () => {
    const header = () => new Response("slow down", { status: 429, headers: { "Retry-After": "2" } });
    const { sleep, rest } = setup([header, ok]);
    await rest.getMessage("1", "2");
    expect(sleep).toHaveBeenCalledExactlyOnceWith(2000);
  });

  it("gives up after the retry limit", async () => {
    const { fetch, sleep, rest } = setup([limited(0.1)], { maxRetries: 2 });
    await expect(rest.sendMessage("1", "hi")).rejects.toMatchObject({
      status: 429,
      retryAfter: 0.1,
    });
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(sleep).toHaveBeenCalledTimes(2);
  });

  it("does not wait for a very long retry_after", async () => {
    const { fetch, sleep, rest } = setup([limited(60)]);
    await expect(rest.sendMessage("1", "hi")).rejects.toThrow(DiscordApiError);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it("reports other errors without retrying or leaking the token", async () => {
    const { fetch, rest } = setup([
      () => Response.json({ message: "Missing Permissions", code: 50013 }, { status: 403 }),
    ]);
    const error = await rest.pinMessage("1", "2").catch((caught: unknown) => caught);
    expect(error).toMatchObject({ status: 403, code: 50013, method: "PUT" });
    expect(String(error)).toContain("Missing Permissions");
    expect(String(error)).not.toContain("test-token");
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
