import { describe, expect, it } from "vitest";
import {
  AnthropicError,
  askWhatToKeep,
  eveningCheckin,
  morningCheckin,
  rewriteState,
  TONE_RULES,
  weeklySummary,
  type GeneratorContext,
} from "../../src/ai";
import { errorReply, FAKE_KEY, fakeFetch, textReply } from "./fake";

const ctx = (fake: ReturnType<typeof fakeFetch>): GeneratorContext => ({
  env: { ANTHROPIC_API_KEY: FAKE_KEY },
  contextText: "Việc: Đọc chương 3",
  deps: fake.deps,
});

const suggestions = ["Gamma", "Alpha", "Beta", "Delta"].map((title) => ({ title }));

describe("generators", () => {
  it("picks Sonnet only for the weekly summary and keeps the tone rules", async () => {
    const cases: [string, (context: GeneratorContext) => Promise<string>][] = [
      ["claude-haiku-5-5", (c) => morningCheckin(c, suggestions)],
      ["claude-haiku-5-5", (c) => eveningCheckin(c)],
      ["claude-sonnet-5-5", (c) => weeklySummary(c)],
      ["claude-haiku-5-5", (c) => rewriteState(c, "cũ", "tuần", null)],
    ];
    for (const [model, call] of cases) {
      const fake = fakeFetch(() => textReply("Nội dung"));
      expect(await call(ctx(fake))).toBe("Nội dung");
      expect(fake.requests[0]!.model).toBe(model);
      expect(fake.requests[0]!.system![0]!.text).toContain(TONE_RULES);
      expect(fake.requests[0]!.tools).toBeUndefined();
    }
  });

  it("passes at most 3 suggestions in the given order", async () => {
    const fake = fakeFetch(() => textReply("ok"));
    await morningCheckin(ctx(fake), suggestions);
    const sent = JSON.stringify(fake.requests[0]!.messages);
    expect(sent).toContain("1. Gamma\\n2. Alpha\\n3. Beta");
    expect(sent).not.toContain("Delta");
  });

  it("falls back to friendly templates when the API fails", async () => {
    const fail = () => fakeFetch(() => errorReply(500));
    expect(await morningCheckin(ctx(fail()), suggestions)).toContain(
      "1. Gamma\n2. Alpha\n3. Beta",
    );
    expect(await morningCheckin(ctx(fail()), [])).toContain("Chào buổi sáng");
    expect(await eveningCheckin(ctx(fail()))).toContain("Hôm nay");
    await expect(weeklySummary(ctx(fail()))).rejects.toThrow(AnthropicError);
  });

  it("rejects truncated output", async () => {
    const fake = fakeFetch(() => textReply("Dở da", "max_tokens"));
    await expect(weeklySummary(ctx(fake))).rejects.toThrow(AnthropicError);
  });

  it("keeps messages within 2000 and the state within 1500 characters", async () => {
    const fake = fakeFetch(() => textReply("chữ ".repeat(1000)));
    expect((await eveningCheckin(ctx(fake))).length).toBeLessThanOrEqual(2000);
    expect((await rewriteState(ctx(fake), "", "t", null)).length).toBeLessThanOrEqual(1500);
  });

  it("preserves the old state and the answer when rewriting fails", async () => {
    const fake = fakeFetch(() => errorReply(400));
    const state = await rewriteState(ctx(fake), "x ".repeat(2000), "tuần", "giữ luận văn");
    expect(state).toContain("giữ luận văn");
    expect(state.length).toBeLessThanOrEqual(1500);
    expect(await rewriteState(ctx(fake), "Đang tập trung: thi", "tuần", null)).toBe(
      "Đang tập trung: thi",
    );
    expect(await rewriteState(ctx(fake), "", "tóm tắt", null)).toBe("tóm tắt");
  });

  it("sends the answer to the model", async () => {
    const fake = fakeFetch(() => textReply("mới"));
    await rewriteState(ctx(fake), "cũ", "tuần", "giữ thói quen đọc");
    expect(JSON.stringify(fake.requests[0]!.messages)).toContain("giữ thói quen đọc");
  });

  it("asks what to keep without calling the API", () => {
    expect(askWhatToKeep()).toContain("giữ lại gì");
    expect(askWhatToKeep().length).toBeLessThanOrEqual(2000);
  });
});
