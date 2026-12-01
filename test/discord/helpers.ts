// Cặp khoá Ed25519 sinh ngay trong test; không dùng key thật.
import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { handleInteraction, type InteractionDeps } from "../../src/discord";
import type { Env } from "../../src/env";

const toHex = (buffer: ArrayBuffer): string =>
  [...new Uint8Array(buffer)].map((byte) => byte.toString(16).padStart(2, "0")).join("");

export async function createSigner() {
  const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;
  const publicKey = toHex(
    (await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer,
  );
  return {
    publicKey,
    async sign(timestamp: string, body: string): Promise<string> {
      return toHex(
        await crypto.subtle.sign(
          { name: "Ed25519" },
          pair.privateKey,
          new TextEncoder().encode(timestamp + body),
        ),
      );
    },
  };
}

export const COACHEE = "111";

export async function createClient() {
  const signer = await createSigner();
  const testEnv: Env = {
    ...(env as unknown as Env),
    DB: env.DB,
    DISCORD_PUBLIC_KEY: signer.publicKey,
    COACHEE_USER_ID: COACHEE,
    TIMEZONE: "Europe/Helsinki",
  };

  /** Gửi một interaction đã ký và chờ xong các việc waitUntil. */
  async function send(payload: unknown, deps: InteractionDeps = {}): Promise<Response> {
    const body = typeof payload === "string" ? payload : JSON.stringify(payload);
    const timestamp = "1700000000";
    const request = new Request("https://worker.test/interactions", {
      method: "POST",
      headers: {
        "X-Signature-Ed25519": await signer.sign(timestamp, body),
        "X-Signature-Timestamp": timestamp,
      },
      body,
    });
    const ctx = createExecutionContext();
    const response = await handleInteraction(request, testEnv, ctx, deps);
    await waitOnExecutionContext(ctx);
    return response;
  }

  return { signer, env: testEnv, send };
}

export interface MessageReply {
  type: number;
  data: { content: string; flags?: number; allowed_mentions: { parse: string[] } };
}

type OptionInput = Record<string, string | number>;

const toOptions = (values: OptionInput) =>
  Object.entries(values).map(([name, value]) => ({ name, value }));

export const taskCommand = (sub: string, values: OptionInput = {}) => ({
  type: 2,
  data: { name: "task", options: [{ type: 1, name: sub, options: toOptions(values) }] },
});

export const streakCommand = { type: 2, data: { name: "streak" } };

export const doneAutocomplete = (value: string) => ({
  type: 4,
  data: {
    name: "task",
    options: [{ type: 1, name: "done", options: [{ name: "task", value, focused: true }] }],
  },
});
