import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import {
  completeTask,
  createTask,
  listOpenTasks,
  markCustomReminderSent,
  markTaskReminded,
} from "../../src/db";
import type { Task } from "../../src/db";
import {
  customReminders,
  eveningReminders,
  morningReminders,
  parseReminderTime,
} from "../../src/logic";
import type { ReminderPlan } from "../../src/logic";
import { helsinki, makeTask } from "./helpers";

const summary = (plan: ReminderPlan) => plan.reminders.map((r) => [r.task.id, r.kind]);

async function apply(plan: ReminderPlan, now: Date): Promise<void> {
  for (const { taskId, flag } of plan.flags) {
    if (flag === "custom") await markCustomReminderSent(env.DB, taskId, now);
    else await markTaskReminded(env.DB, taskId, flag);
  }
}

describe("eveningReminders", () => {
  const now = helsinki("2026-12-01", "21:00");

  it("picks tasks due tomorrow and unnudged overdue tasks", () => {
    const tasks = [
      makeTask(1, { dueDate: "2026-12-02" }),
      makeTask(2, { dueDate: "2026-12-02", dueEveReminded: true }),
      makeTask(3, { dueDate: "2026-11-30" }),
      makeTask(4, { dueDate: "2026-11-01", overdueNudged: true }),
      makeTask(5, { dueDate: "2026-12-01" }), // hôm nay: chưa quá hạn
      makeTask(6, { dueDate: "2026-12-03" }),
      makeTask(7),
      makeTask(8, { dueDate: "2026-12-02", status: "done" }),
      makeTask(9, { dueDate: "2026-11-20" }),
    ];
    const plan = eveningReminders(tasks, now);
    expect(summary(plan)).toEqual([
      [1, "dueEve"],
      [9, "overdue"],
      [3, "overdue"],
    ]);
    expect(plan.flags).toEqual([
      { taskId: 1, flag: "dueEve" },
      { taskId: 9, flag: "overdue" },
      { taskId: 3, flag: "overdue" },
    ]);
  });

  it("uses the Helsinki date, not the UTC date", () => {
    const task = makeTask(1, { dueDate: "2026-12-03" });
    // 22:30 UTC ngày 1 = 00:30 ngày 2 ở Helsinki.
    expect(summary(eveningReminders([task], new Date("2026-12-01T22:30:00Z")))).toEqual([
      [1, "dueEve"],
    ]);
    expect(eveningReminders([task], new Date("2026-12-01T21:30:00Z")).reminders).toEqual([]);
  });

  it("does not modify its input", () => {
    const tasks = [makeTask(2, { dueDate: "2026-12-02" }), makeTask(1, { dueDate: "2026-11-01" })];
    const copy = structuredClone(tasks);
    eveningReminders(tasks, now);
    expect(tasks).toEqual(copy);
  });

  it("nudges an overdue task exactly once over many evenings", async () => {
    const task = await createTask(env.DB, { title: "Nộp bài", dueDate: "2026-12-01" });
    const seen: string[] = [];
    for (let day = 1; day <= 10; day++) {
      const evening = helsinki(`2026-12-${String(day).padStart(2, "0")}`, "21:00");
      const plan = eveningReminders(await listOpenTasks(env.DB), evening);
      seen.push(...plan.reminders.map((r) => `${day}:${r.kind}`));
      await apply(plan, evening);
    }
    expect(seen).toEqual(["2:overdue"]);
    expect((await listOpenTasks(env.DB))[0]).toMatchObject({ id: task.id, overdueNudged: true });
  });
});

describe("morningReminders", () => {
  it("picks tasks due today that were not reminded this morning", () => {
    const tasks = [
      makeTask(1, { dueDate: "2026-12-01", dueEveReminded: true }),
      makeTask(2, { dueDate: "2026-12-01", dueMorningReminded: true }),
      makeTask(3, { dueDate: "2026-12-02" }),
      makeTask(4, { dueDate: "2026-11-30" }),
      makeTask(5, { dueDate: "2026-12-01", status: "done" }),
    ];
    const plan = morningReminders(tasks, helsinki("2026-12-01", "08:00"));
    expect(summary(plan)).toEqual([[1, "dueMorning"]]);
  });

  it("reminds weekend due dates on that morning as well as the evening before", () => {
    const saturdayTask = makeTask(1, { dueDate: "2026-12-05" });
    const sundayTask = makeTask(2, { dueDate: "2026-12-06" });
    const tasks = [saturdayTask, sundayTask];
    expect(summary(morningReminders(tasks, helsinki("2026-12-05", "08:00")))).toEqual([
      [1, "dueMorning"],
    ]);
    expect(summary(morningReminders(tasks, helsinki("2026-12-06", "08:00")))).toEqual([
      [2, "dueMorning"],
    ]);
    expect(summary(eveningReminders(tasks, helsinki("2026-12-04", "21:00")))).toEqual([
      [1, "dueEve"],
    ]);
    expect(summary(eveningReminders(tasks, helsinki("2026-12-05", "21:00")))).toEqual([
      [2, "dueEve"],
    ]);
  });
});

describe("customReminders", () => {
  const now = new Date("2026-12-01T13:00:00.000Z");

  it("picks open, unsent reminders that are due, oldest first", () => {
    const tasks: Task[] = [
      makeTask(1, { remindAt: "2026-12-01T13:00:00.000Z" }),
      makeTask(2, { remindAt: "2026-12-01T13:00:00.001Z" }),
      makeTask(3, { remindAt: "2026-11-30T08:00:00.000Z" }),
      makeTask(4, { remindAt: "2026-12-01T10:00:00.000Z", remindSentAt: now.toISOString() }),
      makeTask(5, { remindAt: "2026-12-01T10:00:00.000Z", status: "done" }),
      makeTask(6),
    ];
    expect(summary(customReminders(tasks, now))).toEqual([
      [3, "custom"],
      [1, "custom"],
    ]);
  });

  it("sends once when flags are applied, and never for finished tasks", async () => {
    const first = await createTask(env.DB, { title: "a", remindAt: now });
    const second = await createTask(env.DB, { title: "b", remindAt: now });
    await completeTask(env.DB, second.id, { doneDate: "2026-12-01", now });
    const plan = customReminders(await listOpenTasks(env.DB), now);
    expect(summary(plan)).toEqual([[first.id, "custom"]]);
    await apply(plan, now);
    expect(customReminders(await listOpenTasks(env.DB), now).reminders).toEqual([]);
  });
});

describe("parseReminderTime", () => {
  // 12:00 thứ Ba 01/12 ở Helsinki (UTC+2).
  const now = new Date("2026-12-01T10:00:00.000Z");

  it.each([
    ["15:00", "2026-12-01T13:00"],
    ["3h chiều", "2026-12-01T13:00"],
    ["3 giờ chiều", "2026-12-01T13:00"],
    ["3h chieu", "2026-12-01T13:00"],
    ["  Lúc 15h ", "2026-12-01T13:00"],
    ["15h30", "2026-12-01T13:30"],
    ["15 giờ 30 phút", "2026-12-01T13:30"],
    ["3h rưỡi chiều", "2026-12-01T13:30"],
    ["vào lúc 3:15 chiều nay", "2026-12-01T13:15"],
    ["3 chiều", "2026-12-01T13:00"],
    ["1h trưa", "2026-12-01T11:00"],
    ["9h tối", "2026-12-01T19:00"],
    ["21:00 tối nay", "2026-12-01T19:00"],
    ["11h đêm", "2026-12-01T21:00"],
    ["12h đêm", "2026-12-01T22:00"],
    ["2h đêm nay", "2026-12-02T00:00"],
    // giờ đã qua (hoặc đúng bây giờ) -> ngày mai
    ["11:00", "2026-12-02T09:00"],
    ["12h trưa", "2026-12-02T10:00"],
    ["8h sáng", "2026-12-02T06:00"],
    ["3h", "2026-12-02T01:00"],
    // nói rõ ngày mai
    ["8h sáng mai", "2026-12-02T06:00"],
    ["ngày mai lúc 15:00", "2026-12-02T13:00"],
    ["tối mai 9h", "2026-12-02T19:00"],
  ])("reads %j", (text, expected) => {
    expect(parseReminderTime(text, now)).toBe(`${expected}:00.000Z`);
  });

  it.each([
    "",
    "abc",
    "15",
    "25:00",
    "15:60",
    "9h chiều",
    "15h sáng",
    "3h chiều tối",
    "mai nay 3h",
    "3h tôi",
    "3h chiều thứ sáu",
    "1 5:00",
    "8h sáng nay", // đã qua
    "2h đêm mai", // không rõ đêm nào
  ])("returns null for %j", (text) => {
    expect(parseReminderTime(text, now)).toBeNull();
  });

  it("does not move 'tonight' to tomorrow once it has passed", () => {
    expect(parseReminderTime("11h đêm nay", helsinki("2026-12-01", "23:30"))).toBeNull();
  });

  it("accepts decomposed Unicode input", () => {
    expect(parseReminderTime("3h chiều".normalize("NFD"), now)).toBe("2026-12-01T13:00:00.000Z");
  });

  it("decides 'today or tomorrow' by the Helsinki date", () => {
    // 00:30 ngày 02/12 ở Helsinki.
    const afterMidnight = new Date("2026-12-01T22:30:00.000Z");
    expect(parseReminderTime("15:00", afterMidnight)).toBe("2026-12-02T13:00:00.000Z");
  });

  it("applies the new offset when tomorrow is across a DST change", () => {
    const beforeSpring = helsinki("2026-03-28", "14:00");
    expect(parseReminderTime("10:00", beforeSpring)).toBe("2026-03-29T07:00:00.000Z");
    expect(parseReminderTime("3:30", beforeSpring)).toBe("2026-03-29T01:30:00.000Z");
    const beforeAutumn = helsinki("2026-10-24", "14:00");
    expect(parseReminderTime("10:00", beforeAutumn)).toBe("2026-10-25T08:00:00.000Z");
  });
});
