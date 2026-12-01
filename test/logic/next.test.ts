import { describe, expect, it } from "vitest";
import type { Task } from "../../src/db";
import { REASON_LABELS, rankNextTasks, topSuggestions } from "../../src/logic";
import { helsinki, makeTask } from "./helpers";

const morning = helsinki("2026-12-01", "09:00");
const evening = helsinki("2026-12-01", "20:00");

const ids = (tasks: Task[], now: Date) => rankNextTasks(tasks, now).map((r) => r.task.id);
const reasonsOf = (task: Task, now: Date) => rankNextTasks([task], now)[0]!.reasons;

describe("rankNextTasks", () => {
  it("puts a big task with a close deadline first", () => {
    const tasks = [
      makeTask(1, { complexity: 1, estimateMinutes: 15 }),
      makeTask(2, { dueDate: "2026-12-12", complexity: 2, estimateMinutes: 30 }),
      makeTask(3, { dueDate: "2026-12-02", complexity: 3, estimateMinutes: 300 }),
      makeTask(4, { dueDate: "2026-12-02", complexity: 1, estimateMinutes: 15 }),
    ];
    for (const now of [morning, evening]) expect(ids(tasks, now)[0]).toBe(3);
    expect(reasonsOf(tasks[2]!, morning)).toEqual(
      expect.arrayContaining(["due_tomorrow", "time_tight", "hard_task_morning"]),
    );
  });

  it("weighs time needed against time left: same deadline, bigger task first", () => {
    const tasks = [
      makeTask(1, { dueDate: "2026-12-04", complexity: 2, estimateMinutes: 30 }),
      makeTask(2, { dueDate: "2026-12-04", complexity: 2, estimateMinutes: 600 }),
    ];
    expect(ids(tasks, morning)).toEqual([2, 1]);
  });

  it.each([
    ["with the same deadline", "2026-12-04"],
    ["without a deadline", null],
  ])("prefers hard work in the morning and light work at night %s", (_name, dueDate) => {
    const tasks = [
      makeTask(1, { dueDate, complexity: 1, estimateMinutes: 15 }),
      makeTask(2, { dueDate, complexity: 3, estimateMinutes: 120 }),
    ];
    expect(ids(tasks, morning)).toEqual([2, 1]);
    expect(ids(tasks, evening)).toEqual([1, 2]);
    expect(ids(tasks, helsinki("2026-12-01", "23:30"))).toEqual([1, 2]);
  });

  it("keeps a hard task due today ahead of light work, even in the evening", () => {
    const tasks = [
      makeTask(1, { dueDate: "2026-12-01", complexity: 1, estimateMinutes: 15 }),
      makeTask(2, { dueDate: "2026-12-01", complexity: 3, estimateMinutes: 120 }),
    ];
    expect(ids(tasks, evening)).toEqual([2, 1]);
    expect(reasonsOf(tasks[1]!, evening)).not.toContain("hard_task_late");
  });

  it("favours quick tasks when little time is left", () => {
    const tasks = [
      makeTask(1, { complexity: 2, estimateMinutes: 180 }),
      makeTask(2, { complexity: 2, estimateMinutes: 20 }),
    ];
    const now = helsinki("2026-12-01", "21:00");
    expect(ids(tasks, now)).toEqual([2, 1]);
    expect(reasonsOf(tasks[0]!, now)).toContain("longer_than_today");
    expect(reasonsOf(tasks[1]!, now)).toContain("quick_task");
    // Sau 22:00 việc ngắn vẫn không bị coi là quá dài.
    expect(reasonsOf(tasks[1]!, helsinki("2026-12-01", "23:00"))).not.toContain(
      "longer_than_today",
    );
  });

  it("ranks overdue above later and undated tasks", () => {
    const tasks = [
      makeTask(1),
      makeTask(2, { dueDate: "2026-12-10" }),
      makeTask(3, { dueDate: "2026-11-20" }),
      makeTask(4, { dueDate: "2026-11-30" }),
    ];
    // Quá hạn lâu hay mới cùng điểm; hạn cũ hơn đứng trước.
    expect(ids(tasks, morning)).toEqual([3, 4, 2, 1]);
    expect(reasonsOf(tasks[2]!, morning)[0]).toBe("overdue");
  });

  it("puts undated tasks after dated ones of the same size", () => {
    const tasks = [makeTask(1), makeTask(2, { dueDate: "2026-12-20" })];
    expect(ids(tasks, morning)).toEqual([2, 1]);
    expect(reasonsOf(tasks[0]!, morning)[0]).toBe("no_due_date");
  });

  it("labels the deadline distance", () => {
    const first = (dueDate: string) => reasonsOf(makeTask(1, { dueDate }), morning)[0];
    expect(first("2026-12-01")).toBe("due_today");
    expect(first("2026-12-02")).toBe("due_tomorrow");
    expect(first("2026-12-04")).toBe("due_soon");
    expect(first("2026-12-05")).toBe("due_later");
  });

  it("uses documented defaults for missing effort", () => {
    const estimate = (fields: Partial<Task>) =>
      rankNextTasks([makeTask(1, fields)], morning)[0]!.estimateMinutes;
    expect(estimate({})).toBe(60);
    expect(estimate({ complexity: 1 })).toBe(30);
    expect(estimate({ complexity: 3 })).toBe(120);
    expect(estimate({ complexity: 3, estimateMinutes: 10 })).toBe(10);
    expect(reasonsOf(makeTask(1), morning)).toContain("estimate_defaulted");
    expect(reasonsOf(makeTask(1, { estimateMinutes: 5 }), morning)).not.toContain(
      "estimate_defaulted",
    );
  });

  it("is deterministic regardless of input order, and skips finished tasks", () => {
    const tasks = [makeTask(3), makeTask(1), makeTask(2), makeTask(4, { status: "done" })];
    expect(ids(tasks, morning)).toEqual([1, 2, 3]);
    expect(rankNextTasks([...tasks].reverse(), morning)).toEqual(rankNextTasks(tasks, morning));
    expect(tasks.map((t) => t.id)).toEqual([3, 1, 2, 4]);
  });

  it("uses the Helsinki time of day", () => {
    const tasks = [
      makeTask(1, { complexity: 1, estimateMinutes: 15 }),
      makeTask(2, { complexity: 3, estimateMinutes: 60 }),
    ];
    // 06:00 UTC = 08:00 Helsinki (sáng); cùng giờ đó ở Tokyo là 15:00.
    const at = new Date("2026-12-01T06:00:00Z");
    expect(ids(tasks, at)).toEqual([2, 1]);
    const night = new Date("2026-12-01T18:00:00Z");
    expect(ids(tasks, night)).toEqual([1, 2]);
    expect(rankNextTasks(tasks, night, { timeZone: "America/New_York" })[0]!.reasons).not.toContain(
      "light_task_evening",
    );
  });

  it("has a Vietnamese label for every reason it emits", () => {
    const tasks = [
      makeTask(1),
      makeTask(2, { dueDate: "2026-11-01", complexity: 3 }),
      makeTask(3, { dueDate: "2026-12-01", complexity: 1, estimateMinutes: 600 }),
    ];
    for (const now of [morning, evening]) {
      for (const { reasons } of rankNextTasks(tasks, now)) {
        for (const reason of reasons) expect(REASON_LABELS[reason]).toBeTruthy();
      }
    }
  });
});

describe("topSuggestions", () => {
  const tasks = [1, 2, 3, 4, 5].map((id) => makeTask(id));

  it("returns three by default", () => {
    expect(topSuggestions(tasks, morning).map((r) => r.task.id)).toEqual([1, 2, 3]);
  });

  it("respects n", () => {
    expect(topSuggestions(tasks, morning, 2)).toHaveLength(2);
    expect(topSuggestions(tasks, morning, 0)).toEqual([]);
    expect(topSuggestions(tasks, morning, -1)).toEqual([]);
    expect(topSuggestions(tasks.slice(0, 1), morning)).toHaveLength(1);
  });
});
