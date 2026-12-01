import { createExecutionContext } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { handleInteraction, verifyDiscordSignature } from "../../src/discord";
import { createClient, createSigner } from "./helpers";

describe("verifyDiscordSignature", () => {
  it("accepts a correct signature", async () => {
    const signer = await createSigner();
    const body = JSON.stringify({ type: 1, text: "tiếng Việt 🎉" });
    const signature = await signer.sign("123", body);
    const input = { publicKey: signer.publicKey, signature, timestamp: "123", body };
    expect(await verifyDiscordSignature(input)).toBe(true);
  });

  it("rejects tampering, another key and malformed input", async () => {
    const signer = await createSigner();
    const other = await createSigner();
    const signature = await signer.sign("123", "body");
    const good = { publicKey: signer.publicKey, signature, timestamp: "123", body: "body" };
    for (const bad of [
      { ...good, body: "body " },
      { ...good, timestamp: "124" },
      { ...good, timestamp: null },
      { ...good, publicKey: other.publicKey },
      { ...good, publicKey: "" },
      { ...good, publicKey: "zz".repeat(32) },
      { ...good, signature: null },
      { ...good, signature: "abc" },
      { ...good, signature: "0".repeat(128) },
    ]) {
      expect(await verifyDiscordSignature(bad)).toBe(false);
    }
  });
});

describe("handleInteraction: transport", () => {
  it("answers PING with PONG", async () => {
    const { send } = await createClient();
    const response = await send({ type: 1 });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ type: 1 });
  });

  it("returns 401 for a bad or missing signature", async () => {
    const { env, signer } = await createClient();
    const signature = await signer.sign("1", '{"type":1}');
    const attempts: [Record<string, string>, string][] = [
      [{}, '{"type":1}'],
      [{ "X-Signature-Ed25519": signature, "X-Signature-Timestamp": "2" }, '{"type":1}'],
      [{ "X-Signature-Ed25519": signature, "X-Signature-Timestamp": "1" }, '{"type":2}'],
    ];
    for (const [headers, body] of attempts) {
      const request = new Request("https://worker.test/", { method: "POST", headers, body });
      const response = await handleInteraction(request, env, createExecutionContext());
      expect(response.status).toBe(401);
    }
  });

  it("rejects non-POST, bad JSON and unknown types", async () => {
    const { env, send } = await createClient();
    const get = await handleInteraction(
      new Request("https://worker.test/"),
      env,
      createExecutionContext(),
    );
    expect(get.status).toBe(405);
    expect((await send("not json")).status).toBe(400);
    expect((await send({ type: 99 })).status).toBe(400);
  });
});
