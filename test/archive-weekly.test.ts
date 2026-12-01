import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import {
  addToArchive,
  createPendingQuestion,
  getOpenPendingQuestion,
  getWeeklySummary,
  listExpiredPendingQuestions,
  listWeeklySummaries,
  resolvePendingQuestion,
  saveWeeklySummary,
  searchArchive,
} from "../src/db";

const db = () => env.DB;
const contents = async (query: string, limit?: number) =>
  (await searchArchive(db(), query, { limit })).map((entry) => entry.content);

describe("archive", () => {
  it("stores content with cleaned tags", async () => {
    const entry = await addToArchive(db(), {
      content: "Ghi chú",
      tags: [" toán ", "học kỳ 1", "toán", ""],
    });
    expect(entry.tags).toEqual(["toán", "học-kỳ-1"]);
    expect((await addToArchive(db(), { content: "x" })).tags).toEqual([]);
  });

  it("searches content and tags ignoring case, diacritics and đ", async () => {
    await addToArchive(db(), { content: "Đã đọc xong chương Đại số", tags: ["toán"] });
    await addToArchive(db(), { content: "Mua sữa", tags: ["đi-chợ"] });

    for (const query of ["đọc", "doc", "ĐỌC", "dai so", "toan", "đại số".normalize("NFD")]) {
      expect(await contents(query), query).toEqual(["Đã đọc xong chương Đại số"]);
    }
    expect(await contents("cho")).toEqual(["Mua sữa"]);
    expect(await contents("bơi lội")).toEqual([]);
  });

  it("prefers entries matching every word, otherwise any word", async () => {
    await addToArchive(db(), { content: "luyện nghe tiếng Anh" });
    await addToArchive(db(), { content: "luyện viết" });
    expect(await contents("luyện nghe")).toEqual(["luyện nghe tiếng Anh"]);
    expect((await contents("nghe viết")).sort()).toEqual(["luyện nghe tiếng Anh", "luyện viết"]);
    expect(await contents("luyện", 1)).toHaveLength(1);
  });

  it("treats FTS5 syntax in user input as plain words", async () => {
    await addToArchive(db(), { content: "kế hoạch AND mục tiêu" });
    const hostile = [
      '"',
      '""',
      "a AND",
      "OR",
      "NOT mục",
      "NEAR(a b)",
      "content:mục",
      "mục*",
      "(mục",
      "^mục",
      "-mục",
      "'; DROP TABLE archive; --",
    ];
    for (const query of hostile) {
      await expect(searchArchive(db(), query), query).resolves.toBeInstanceOf(Array);
    }
    expect(await contents('mục" OR "zzz')).toEqual(["kế hoạch AND mục tiêu"]);
    expect(await contents("AND")).toEqual(["kế hoạch AND mục tiêu"]);
    expect(await contents("  ")).toEqual([]);
    expect(await contents('*"():')).toEqual([]);
    expect(await contents("từ ".repeat(500))).toEqual([]);
  });

  it("keeps the index in sync on update", async () => {
    const entry = await addToArchive(db(), { content: "bản cũ" });
    await db().prepare("UPDATE archive SET content = ? WHERE id = ?").bind("đổi mới", entry.id).run();
    expect(await contents("cũ")).toEqual([]);
    expect(await contents("doi moi")).toEqual(["đổi mới"]);
  });

  it("refuses to delete archived rows", async () => {
    await addToArchive(db(), { content: "giữ lại" });
    await expect(db().prepare("DELETE FROM archive").run()).rejects.toThrow(/never be deleted/);
    expect(await contents("giữ")).toEqual(["giữ lại"]);
  });
});

describe("weekly summaries", () => {
  it("upserts by week and lists newest first", async () => {
    await saveWeeklySummary(db(), "2026-11-23", "tuần 1");
    await saveWeeklySummary(db(), "2026-11-30", "nháp");
    await saveWeeklySummary(db(), "2026-11-30", "tuần 2");
    expect((await getWeeklySummary(db(), "2026-11-30"))?.content).toBe("tuần 2");
    expect(await getWeeklySummary(db(), "2026-12-07")).toBeNull();
    expect((await listWeeklySummaries(db())).map((s) => s.content)).toEqual(["tuần 2", "tuần 1"]);
  });
});

describe("pending questions", () => {
  const ask = () =>
    createPendingQuestion(
      db(),
      {
        kind: "weekly_keep",
        refKey: "2026-11-30",
        channelId: "weekly",
        messageId: "42",
        expiresAt: "2026-12-07T08:00:00+02:00",
      },
      new Date("2026-12-06T19:00:00Z"),
    );

  it("asks once per week", async () => {
    const question = await ask();
    expect(question).toMatchObject({
      status: "open",
      messageId: "42",
      expiresAt: "2026-12-07T06:00:00.000Z",
      answer: null,
    });
    expect(await ask()).toBeNull();
    expect(await getOpenPendingQuestion(db(), "weekly_keep")).toEqual(question);
    expect(await getOpenPendingQuestion(db(), "other")).toBeNull();
  });

  it("expires and resolves only once", async () => {
    const question = await ask();
    expect(await listExpiredPendingQuestions(db(), new Date("2026-12-07T05:59:00Z"))).toEqual([]);
    expect(await listExpiredPendingQuestions(db(), new Date("2026-12-07T06:00:00Z"))).toEqual([
      question,
    ]);
    const id = question!.id;
    expect(await resolvePendingQuestion(db(), id, { status: "answered", answer: "toán" })).toBe(true);
    expect(await resolvePendingQuestion(db(), id, { status: "expired" })).toBe(false);
    expect(await getOpenPendingQuestion(db(), "weekly_keep")).toBeNull();
  });
});
