import { describe, expect, it } from "vitest";
import { addDays, formatEstimate, renderBoard, truncate } from "../../src/logic";
import { helsinki, makeTask } from "./helpers";

const now = helsinki("2026-12-01", "10:00");

describe("renderBoard", () => {
  it("groups open tasks with effort details", () => {
    const board = renderBoard(
      [
        makeTask(1, { title: "Không hạn" }),
        makeTask(2, { title: "Tuần sau", dueDate: "2026-12-08", complexity: 2 }),
        makeTask(3, {
          title: "Hôm nay\nxuống dòng",
          dueDate: "2026-12-01",
          estimateMinutes: 90,
          complexity: 3,
        }),
        makeTask(4, { title: "Hôm qua", dueDate: "2026-11-30", estimateMinutes: 30 }),
        makeTask(5, { title: "Xong rồi", status: "done" }),
      ],
      now,
    );
    expect(board).toBe(
      [
        "📋 **Bảng việc** — thứ Ba 01/12",
        "",
        "🌱 **Đã qua hạn** (khi nào sẵn sàng thì làm, dời hạn cũng được)",
        "• #4 Hôm qua — hạn T2 30/11 · ~30 phút",
        "",
        "📌 **Hôm nay**",
        "• #3 Hôm nay xuống dòng — ~1 giờ 30 phút · độ phức tạp 3/3",
        "",
        "🗓️ **Sắp tới**",
        "• #2 Tuần sau — hạn T3 08/12 · độ phức tạp 2/3",
        "",
        "💭 **Chưa có hạn**",
        "• #1 Không hạn",
      ].join("\n"),
    );
  });

  it("omits empty groups and has a friendly empty state", () => {
    const board = renderBoard([makeTask(1)], now);
    expect(board).not.toContain("Hôm nay");
    expect(renderBoard([makeTask(1, { status: "done" })], now)).toContain("không có việc nào");
  });

  it("moves a task to overdue at Helsinki midnight", () => {
    const task = makeTask(1, { dueDate: "2026-12-01" });
    expect(renderBoard([task], new Date("2026-12-01T21:59:00Z"))).toContain("Hôm nay");
    expect(renderBoard([task], new Date("2026-12-01T22:00:00Z"))).toContain("Đã qua hạn");
  });

  it("stays within 2000 characters, shows every group and counts what is hidden", () => {
    const long = "chữ rất dài ".repeat(30);
    const tasks = Array.from({ length: 200 }, (_, i) => {
      const dueDate = [addDays("2026-12-01", -3), "2026-12-01", "2026-12-20", null][i % 4]!;
      return makeTask(i + 1, { title: long, dueDate });
    });
    const board = renderBoard(tasks, now);
    expect(board.length).toBeLessThanOrEqual(2000);
    expect(board.length).toBeGreaterThan(1500);
    for (const heading of ["Đã qua hạn", "Hôm nay", "Sắp tới", "Chưa có hạn"]) {
      expect(board).toContain(heading);
    }
    const shown = board.match(/^• #/gm)!.length;
    const hidden = [...board.matchAll(/và (\d+) việc nữa/g)].reduce((s, m) => s + Number(m[1]), 0);
    expect(shown + hidden).toBe(200);
  });

  it("gives today's tasks the space first", () => {
    const tasks = [
      ...Array.from({ length: 12 }, (_, i) => makeTask(i + 1, { dueDate: "2026-12-01" })),
      ...Array.from({ length: 300 }, (_, i) => makeTask(i + 100, { dueDate: "2026-11-01" })),
    ];
    const board = renderBoard(tasks, now);
    expect(board.length).toBeLessThanOrEqual(2000);
    expect(board).toContain("• #12 ");
  });
});

describe("format helpers", () => {
  it("formats estimates", () => {
    expect([45, 60, 135].map(formatEstimate)).toEqual(["~45 phút", "~1 giờ", "~2 giờ 15 phút"]);
  });

  it("truncates without splitting a surrogate pair", () => {
    expect(truncate("abcdef", 4)).toBe("abc…");
    expect(truncate("ab😀cd", 4)).toBe("ab…");
    expect(truncate("abc", 3)).toBe("abc");
    expect(truncate("abc", 0)).toBe("");
  });
});
