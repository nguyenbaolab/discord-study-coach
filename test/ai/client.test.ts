import { describe, expect, it } from "vitest";
import {
  ANTHROPIC_VERSION,
  AnthropicError,
  clampText,
  createMessage,
  MODEL_CHAT,
  MODEL_WEEKLY,
  responseText,
  type MessageRequest,
} from "../../src/ai";
import { errorReply, FAKE_KEY, fakeFetch, textReply } from "./fake";

const request: MessageRequest = {
  model: MODEL_CHAT,
  max_tokens: 100,
  messages: [{ role: "user", content: "chào" }],
};

describe("createMessage", () => {
  it("uses the agreed model ids", () => {
    expect(MODEL_CHAT).toBe("claude-haiku-5-5");
    expect(MODEL_WEEKLY).toBe("claude-sonnet-5-5");
  });

  it("sends the key and version headers", async () => {
    const fake = fakeFetch(() => textReply("ok"));
    const response = await createMessage(FAKE_KEY, request, fake.deps);
    expect(responseText(response)).toBe("ok");
    expect(fake.inits[0]!.headers).toMatchObject({
      "x-api-key": FAKE_KEY,
      "anthropic-version": ANTHROPIC_VERSION,
    });
    expect(fake.requests[0]).toEqual(request);
  });

  it("retries 429, 500 and 529, then succeeds", async () => {
    const fake = fakeFetch(
      () => errorReply(429, { "retry-after": "2" }),
      () => errorReply(529),
      () => textReply("ok"),
    );
    await createMessage(FAKE_KEY, request, fake.deps);
    expect(fake.requests).toHaveLength(3);
    expect(fake.delays).toEqual([2000, 1000]);
  });

  it("stops after the retry limit", async () => {
    const fake = fakeFetch(() => errorReply(500));
    await expect(createMessage(FAKE_KEY, request, fake.deps)).rejects.toMatchObject({
      kind: "http",
      status: 500,
    });
    expect(fake.requests).toHaveLength(3);
  });

  it("does not retry client errors or a very long retry-after", async () => {
    for (const reply of [
      () => errorReply(400),
      () => errorReply(401),
      () => errorReply(429, { "retry-after": "600" }),
    ]) {
      const fake = fakeFetch(reply);
      await expect(createMessage(FAKE_KEY, request, fake.deps)).rejects.toThrow(AnthropicError);
      expect(fake.requests).toHaveLength(1);
    }
  });

  it("times out", async () => {
    const hang = (_url: string, init: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init.signal!.addEventListener("abort", () => reject(new Error("aborted")));
      });
    await expect(
      createMessage(FAKE_KEY, request, { fetch: hang, timeoutMs: 10 }),
    ).rejects.toMatchObject({ kind: "timeout" });
  });

  it("never puts the key or the underlying error into the thrown error", async () => {
    const broken = async (): Promise<Response> => {
      throw new Error(`header x-api-key ${FAKE_KEY}`);
    };
    const error = await createMessage(FAKE_KEY, request, { fetch: broken }).catch(
      (caught: unknown) => caught as AnthropicError,
    );
    expect(error).toMatchObject({ kind: "network" });
    expect(JSON.stringify(error) + String(error)).not.toContain(FAKE_KEY);
  });

  it("rejects a malformed body", async () => {
    for (const body of ["not json", "{}", "null"]) {
      const fake = fakeFetch(() => new Response(body));
      await expect(createMessage(FAKE_KEY, request, fake.deps)).rejects.toMatchObject({
        kind: "invalid_response",
      });
    }
  });
});

describe("clampText", () => {
  it("keeps short text and cuts long text within the limit", () => {
    expect(clampText("ngắn", 10)).toBe("ngắn");
    expect(clampText("một hai ba bốn năm", 12)).toBe("một hai ba…");
    const emoji = clampText("💛".repeat(20), 10);
    expect(emoji.length).toBeLessThanOrEqual(10);
    expect(emoji).toBe(`${"💛".repeat(4)}…`);
  });
});
