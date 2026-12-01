import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { addToArchive, searchArchive } from "../../src/db";
import {
  extractKeywords,
  fallbackState,
  planWeeklyArchive,
  toFtsQuery,
} from "../../src/logic";
import { helsinki, makeCheckin, makeTask } from "./helpers";

// Chủ nhật 06/12/2026, sau tóm tắt tuần. Giữ check-in từ 23/11.
const now = helsinki("2026-12-06", "21:35");
const oldState = { version: 3, content: "## Ý chính\n- ôn thi toán", createdAt: "2026-11-29T20:00:00.000Z" };

const checkins = [
  makeCheckin(1, "2026-11-20", { content: "đọc đại số", kind: "morning" }),
  makeCheckin(2, "2026-11-22"),
  makeCheckin(3, "2026-11-23"),
  makeCheckin(4, "2026-12-06"),
];
const tasks = [
  makeTask(1, { dueDate: "2026-12-10" }),
  makeTask(2, {
    title: "Nộp báo cáo",
    notes: "bản PDF",
    status: "done",
    dueDate: "2026-12-04",
    doneAt: "2026-12-03T10:00:00.000Z",
    doneDate: "2026-12-03",
  }),
  makeTask(3),
];

describe("planWeeklyArchive", () => {
  it("separates what stays from what is archived", () => {
    const plan = planWeeklyArchive({ now, checkins, tasks, oldState });
    expect(plan.keep.openTasks.map((t) => t.id)).toEqual([1, 3]);
    expect(plan.keep.recentCheckins.map((c) => c.id)).toEqual([3, 4]);
    expect(plan.archive).toEqual([
      { content: "Check-in 2026-11-20 (sáng): đọc đại số", tags: ["check-in", "2026-11-20"] },
      { content: "Check-in 2026-11-22 (tối): check-in 2", tags: ["check-in", "2026-11-22"] },
      {
        content: "Việc đã xong #2: Nộp báo cáo (xong 2026-12-03, hạn 2026-12-04)\nbản PDF",
        tags: ["việc-xong", "2026-12-03"],
      },
      {
        content: "Trạng thái phiên bản 3 (ghi 2026-11-29):\n## Ý chính\n- ôn thi toán",
        tags: ["trạng-thái", "2026-11-29"],
      },
    ]);
    expect(plan.cursor).toEqual({
      checkinsThrough: "2026-11-22",
      tasksDoneThrough: now.toISOString(),
      stateVersion: 3,
    });
  });

  it("does not archive anything twice, and picks up what is new next week", () => {
    const first = planWeeklyArchive({ now, checkins, tasks, oldState });
    const again = planWeeklyArchive({ now, checkins, tasks, oldState, cursor: first.cursor });
    expect(again.archive).toEqual([]);
    expect(again.cursor).toEqual(first.cursor);

    // Việc xong ngay sau lần chạy trước, cùng ngày local.
    const lateDone = makeTask(4, {
      status: "done",
      doneAt: helsinki("2026-12-06", "22:30").toISOString(),
      doneDate: "2026-12-06",
    });
    const next = planWeeklyArchive({
      now: helsinki("2026-12-13", "21:35"),
      checkins,
      tasks: [...tasks, lateDone],
      oldState: { ...oldState, version: 4 },
      cursor: first.cursor,
    });
    expect(next.archive.map((a) => a.tags.join(" "))).toEqual([
      "check-in 2026-11-23",
      "việc-xong 2026-12-06",
      "trạng-thái 2026-11-29",
    ]);
    expect(next.cursor.checkinsThrough).toBe("2026-11-29");
  });

  it("works without a previous state", () => {
    const plan = planWeeklyArchive({ now, checkins: [], tasks: [], oldState: null });
    expect(plan.archive).toEqual([]);
    expect(plan.cursor.stateVersion).toBeNull();
  });

  it("produces entries that can be found by keyword", async () => {
    for (const entry of planWeeklyArchive({ now, checkins, tasks, oldState }).archive) {
      await addToArchive(env.DB, entry, now);
    }
    const hits = await searchArchive(env.DB, "dai so");
    expect(hits.map((h) => h.content)).toEqual(["Check-in 2026-11-20 (sáng): đọc đại số"]);
    expect(await searchArchive(env.DB, "báo cáo")).toHaveLength(1);
  });
});

describe("fallbackState", () => {
  const open = [makeTask(2), makeTask(1, { title: "Ôn\ngiải tích", dueDate: "2026-12-09", estimateMinutes: 45 })];

  it("keeps main points and lists the current open tasks", () => {
    const old = [
      "## Ý chính",
      "- đang tập trung giải tích",
      "",
      "",
      "## Việc chưa xong",
      "- #9 việc cũ đã xong",
      "### chi tiết",
      "- phụ",
      "## Thói quen",
      "- học buổi sáng",
    ].join("\n");
    expect(fallbackState({ ...oldState, content: old }, [...open, makeTask(5, { status: "done" })])).toBe(
      [
        "## Ý chính",
        "- đang tập trung giải tích",
        "",
        "## Thói quen",
        "- học buổi sáng",
        "",
        "## Việc chưa xong lúc chốt tuần",
        "- #1 Ôn giải tích (hạn 2026-12-09 · ~45 phút)",
        "- #2 Việc 2",
      ].join("\n"),
    );
  });

  it("is stable when applied week after week", () => {
    const once = fallbackState("Mục tiêu: qua môn toán", open);
    expect(fallbackState(once, open)).toBe(once);
    expect(fallbackState(fallbackState(once, open), open)).toBe(once);
  });

  it("handles no previous state and no tasks", () => {
    expect(fallbackState(null, [])).toBe("## Việc chưa xong lúc chốt tuần\n(không có)");
  });

  it("stays within the size limit and keeps both parts", () => {
    const points = Array.from({ length: 300 }, (_, i) => `- ý ${i} ${"a".repeat(30)}`).join("\n");
    const many = Array.from({ length: 100 }, (_, i) => makeTask(i + 1, { title: "b".repeat(100) }));
    let state = fallbackState(points, many);
    expect(state.length).toBeLessThanOrEqual(2000);
    expect(state).toContain("- ý 0 ");
    expect(state).toContain("- #1 ");
    expect(state).toMatch(/còn \d+ việc nữa/);
    expect(state.match(/lược bớt/g)).toHaveLength(1);
    expect(fallbackState(state, many)).toBe(state);
    // Ngân sách nhỏ hơn thì cắt tiếp, vẫn chỉ một ghi chú.
    state = fallbackState(state, many, { maxChars: 600 });
    expect(state.length).toBeLessThanOrEqual(600);
    expect(state.match(/lược bớt/g)).toHaveLength(1);
    expect(fallbackState(points, many, { maxChars: 50 }).length).toBeLessThanOrEqual(50);
  });

  it("gives short sections' spare room to the other section", () => {
    const many = Array.from({ length: 30 }, (_, i) => makeTask(i + 1));
    expect(fallbackState("- ngắn", many)).toContain("- #30 ");
  });
});

describe("FTS keyword normalisation", () => {
  it("quotes every word and drops operators and quotes", () => {
    // đ đổi thành d giống trigger đánh chỉ mục của archive.
    expect(toFtsQuery('Đại "số" AND (toán*) OR NEAR:x -y ^z')).toBe(
      '"dại" "số" "and" "toán" "or" "near" "x" "y" "z"',
    );
    expect(toFtsQuery("ôn thi", "any")).toBe('"ôn" OR "thi"');
    expect(toFtsQuery('  "" * () : - ')).toBeNull();
    expect(toFtsQuery("")).toBeNull();
  });

  it("deduplicates, folds đ, normalises Unicode and caps the term count", () => {
    expect(extractKeywords("Đọc đọc ĐỌC")).toEqual(["dọc"]);
    expect(extractKeywords("số".normalize("NFD"))).toEqual(["số"]);
    expect(extractKeywords(Array.from({ length: 40 }, (_, i) => `t${i}`).join(" "))).toHaveLength(16);
  });

  it.each(['"', 'a" OR "b', "NEAR(a b)", "content:abc*", "a AND NOT", "́ x", "{a} + b", "'; DROP TABLE archive;--"])(
    "builds a query SQLite accepts for %j",
    async (text) => {
      await addToArchive(env.DB, { content: "đại số tuyến tính" });
      const query = toFtsQuery(text, "any");
      if (query === null) return;
      await expect(
        env.DB.prepare("SELECT rowid FROM archive_fts WHERE archive_fts MATCH ?").bind(query).all(),
      ).resolves.toBeDefined();
    },
  );

  it("matches content indexed by the database", async () => {
    await addToArchive(env.DB, { content: "Đại số tuyến tính" });
    const { results } = await env.DB.prepare(
      "SELECT rowid FROM archive_fts WHERE archive_fts MATCH ?",
    )
      .bind(toFtsQuery("đại SỐ"))
      .all();
    expect(results).toHaveLength(1);
  });
});
