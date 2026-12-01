// Fetch giả: không gọi API thật, không cần key.
import { env } from "cloudflare:workers";
import type { ChatEnv, ContentBlock, MessageRequest } from "../../src/ai";

export const FAKE_KEY = "test-key-not-real";

export const chatEnv = (): ChatEnv => ({
  DB: env.DB,
  ANTHROPIC_API_KEY: FAKE_KEY,
  TIMEZONE: "Europe/Helsinki",
  CHANNEL_TASKS_ID: "1",
  CHANNEL_CHECKIN_ID: "2",
  CHANNEL_CHAT_ID: "3",
  CHANNEL_WEEKLY_ID: "4",
});

export const textReply = (text: string, stopReason = "end_turn"): Response =>
  Response.json({ content: [{ type: "text", text }], stop_reason: stopReason });

let nextId = 0;
export const toolReply = (...calls: [name: string, input: unknown][]): Response => {
  const content: ContentBlock[] = [
    { type: "thinking", thinking: "", signature: "sig" },
    ...calls.map(
      ([name, input]): ContentBlock => ({
        type: "tool_use",
        id: `toolu_${++nextId}`,
        name,
        input,
      }),
    ),
  ];
  return Response.json({ content, stop_reason: "tool_use" });
};

export const errorReply = (status: number, headers: Record<string, string> = {}): Response =>
  new Response('{"type":"error"}', { status, headers });

/** Trả lần lượt các response; hết danh sách thì lặp lại phần tử cuối. */
export function fakeFetch(...replies: (() => Response)[]) {
  const requests: MessageRequest[] = [];
  const inits: RequestInit[] = [];
  const delays: number[] = [];
  return {
    requests,
    inits,
    delays,
    deps: {
      fetch: async (_url: string, init: RequestInit): Promise<Response> => {
        const reply = replies[Math.min(requests.length, replies.length - 1)]!;
        requests.push(JSON.parse(String(init.body)) as MessageRequest);
        inits.push(init);
        return reply();
      },
      sleep: async (ms: number): Promise<void> => {
        delays.push(ms);
      },
    },
  };
}
