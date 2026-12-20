import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import {
  completeTask,
  createTask,
  findTasks,
  getTask,
  listDueCustomReminders,
  listOpenTasks,
  listTasksDoneBetween,
  markCustomReminderSent,
  markTaskReminded,
  resetOpenTasks,
  expireTask,
  setTaskEffort,
  updateTask,
} from "../src/db";

const db = () => env.DB;
const NOW = new Date("2026-12-01T10:00:00.000Z");

describe("createTask / getTask", () => {
  it("creates an open task with defaults", async () => {
    const task = await createTask(db(), { title: "  Đọc chương 3 " }, NOW);
    expect(task).toEqual({
      id: task.id,
      title: "Đọc chương 3",
      notes: null,
      dueDate: null,
      estimateMinutes: null,
      complexity: null,
      status: "open",
      createdAt: NOW.toISOString(),
      doneAt: null,
      doneDate: null,
      remindAt: null,
      remindSentAt: null,
      dueEveReminded: false,
      dueMorningReminded: false,
      overdueNudged: false,
      resetAt: null,
    });
    expect(await getTask(db(), task.id)).toEqual(task);
    expect(await getTask(db(), 999)).toBeNull();
  });

  it("stores all fields and normalizes remindAt to UTC", async () => {
    const task = await createTask(db(), {
      title: "Nộp bài",
      notes: "PDF",
      dueDate: "2026-12-05",
      estimateMinutes: 90,
      complexity: 3,
      remindAt: "2026-12-04T15:00:00+02:00",
    });
    expect(task).toMatchObject({
      notes: "PDF",
      dueDate: "2026-12-05",
      estimateMinutes: 90,
      complexity: 3,
      remindAt: "2026-12-04T13:00:00.000Z",
    });
  });

  it("rejects invalid input", async () => {
    await expect(createTask(db(), { title: "  " })).rejects.toThrow(RangeError);
    await expect(createTask(db(), { title: "a", dueDate: "2026-02-30" })).rejects.toThrow(RangeError);
    await expect(createTask(db(), { title: "a", dueDate: "mai" })).rejects.toThrow(RangeError);
    await expect(createTask(db(), { title: "a", remindAt: "2026-12-04T15:00:00" })).rejects.toThrow(
      RangeError,
    );
    await expect(createTask(db(), { title: "a", estimateMinutes: 0 })).rejects.toThrow(RangeError);
    await expect(createTask(db(), { title: "a", estimateMinutes: 1.5 })).rejects.toThrow(RangeError);
    await expect(createTask(db(), { title: "a", complexity: 4 as 3 })).rejects.toThrow(RangeError);
    expect(await listOpenTasks(db())).toEqual([]);
  });

  it("enforces estimate and complexity CHECK constraints in the database", async () => {
    const insert = (column: string, value: number) =>
      env.DB.prepare(`INSERT INTO tasks (title, created_at, ${column}) VALUES ('a', 'x', ?)`)
        .bind(value)
        .run();
    await expect(insert("complexity", 0)).rejects.toThrow(/CHECK/);
    await expect(insert("complexity", 4)).rejects.toThrow(/CHECK/);
    await expect(insert("estimate_minutes", -5)).rejects.toThrow(/CHECK/);
    await expect(insert("estimate_minutes", 2.5)).rejects.toThrow(/CHECK/);
  });
});

describe("updateTask / setTaskEffort", () => {
  it("changes only the provided fields and clears with null", async () => {
    const task = await createTask(db(), { title: "a", notes: "n", dueDate: "2026-12-05" });
    const renamed = await updateTask(db(), task.id, { title: "b" });
    expect(renamed).toMatchObject({ title: "b", notes: "n", dueDate: "2026-12-05" });
    const cleared = await updateTask(db(), task.id, { notes: null, dueDate: null });
    expect(cleared).toMatchObject({ title: "b", notes: null, dueDate: null });
    expect(await updateTask(db(), task.id, {})).toEqual(cleared);
    expect(await updateTask(db(), 999, { title: "x" })).toBeNull();
  });

  it("resets due reminder flags only when the due date really changes", async () => {
    const task = await createTask(db(), { title: "a", dueDate: "2026-12-05" });
    await markTaskReminded(db(), task.id, "dueEve");
    await markTaskReminded(db(), task.id, "dueMorning");
    await markTaskReminded(db(), task.id, "overdue");

    const same = await updateTask(db(), task.id, { dueDate: "2026-12-05", title: "b" });
    expect(same).toMatchObject({
      dueEveReminded: true,
      dueMorningReminded: true,
      overdueNudged: true,
    });
    const moved = await updateTask(db(), task.id, { dueDate: "2026-12-08" });
    expect(moved).toMatchObject({
      dueEveReminded: false,
      dueMorningReminded: false,
      overdueNudged: false,
      resetAt: null,
    });
  });

  it("resets remindSentAt only when remindAt really changes", async () => {
    const task = await createTask(db(), { title: "a", remindAt: "2026-12-01T09:00:00Z" });
    await markCustomReminderSent(db(), task.id, NOW);
    const same = await updateTask(db(), task.id, { remindAt: "2026-12-01T11:00:00+02:00" });
    expect(same?.remindSentAt).toBe(NOW.toISOString());
    const moved = await updateTask(db(), task.id, { remindAt: "2026-12-02T09:00:00Z" });
    expect(moved?.remindSentAt).toBeNull();
  });

  it("edits estimate and complexity independently", async () => {
    const task = await createTask(db(), { title: "a", notes: "n", estimateMinutes: 30 });
    expect(await setTaskEffort(db(), task.id, { complexity: 2 })).toMatchObject({
      estimateMinutes: 30,
      complexity: 2,
      notes: "n",
    });
    expect(await setTaskEffort(db(), task.id, { estimateMinutes: 45 })).toMatchObject({
      estimateMinutes: 45,
      complexity: 2,
    });
    expect(
      await setTaskEffort(db(), task.id, { estimateMinutes: null, complexity: null }),
    ).toMatchObject({ estimateMinutes: null, complexity: null });
    expect(await updateTask(db(), task.id, { estimateMinutes: 10, complexity: 1 })).toMatchObject({
      estimateMinutes: 10,
      complexity: 1,
    });
    await expect(setTaskEffort(db(), task.id, { estimateMinutes: -1 })).rejects.toThrow(RangeError);
    expect(await setTaskEffort(db(), 999, { complexity: 1 })).toBeNull();
  });
});

describe("completeTask / listing", () => {
  it("completes once and records the local date", async () => {
    const task = await createTask(db(), { title: "a" });
    // 22:30 UTC đã sang ngày hôm sau ở Helsinki.
    const now = new Date("2026-12-01T22:30:00.000Z");
    const done = await completeTask(db(), task.id, { doneDate: "2026-12-02", now });
    expect(done).toMatchObject({ status: "done", doneAt: now.toISOString(), doneDate: "2026-12-02" });
    expect(await completeTask(db(), task.id, { doneDate: "2026-12-03" })).toBeNull();
    expect((await getTask(db(), task.id))?.doneDate).toBe("2026-12-02");
    expect(await completeTask(db(), 999, { doneDate: "2026-12-03" })).toBeNull();
  });

  it("lists open tasks by due date with undated last, with filters", async () => {
    await createTask(db(), { title: "không hạn" });
    await createTask(db(), { title: "sau", dueDate: "2026-12-10" });
    await createTask(db(), { title: "quá hạn", dueDate: "2026-11-28" });
    await createTask(db(), { title: "hôm nay", dueDate: "2026-12-01" });
    const done = await createTask(db(), { title: "xong", dueDate: "2026-11-01" });
    await completeTask(db(), done.id, { doneDate: "2026-12-01" });

    const titles = async (filter?: Parameters<typeof listOpenTasks>[1]) =>
      (await listOpenTasks(db(), filter)).map((task) => task.title);
    expect(await titles()).toEqual(["quá hạn", "hôm nay", "sau", "không hạn"]);
    expect(await titles({ dueOn: "2026-12-01" })).toEqual(["hôm nay"]);
    expect(await titles({ dueBefore: "2026-12-01" })).toEqual(["quá hạn"]);

    const finished = await listTasksDoneBetween(db(), "2026-12-01", "2026-12-07");
    expect(finished.map((task) => task.title)).toEqual(["xong"]);
    expect(await listTasksDoneBetween(db(), "2026-12-02", "2026-12-07")).toEqual([]);
  });
});

describe("reminders", () => {
  it("returns due custom reminders once, skipping future and done tasks", async () => {
    const due = await createTask(db(), { title: "đến giờ", remindAt: "2026-12-01T10:00:00Z" });
    await createTask(db(), { title: "chưa tới", remindAt: "2026-12-01T10:00:01Z" });
    const done = await createTask(db(), { title: "xong", remindAt: "2026-12-01T09:00:00Z" });
    await completeTask(db(), done.id, { doneDate: "2026-12-01" });

    expect((await listDueCustomReminders(db(), NOW)).map((task) => task.id)).toEqual([due.id]);
    expect(await markCustomReminderSent(db(), due.id, NOW)).toBe(true);
    expect(await markCustomReminderSent(db(), due.id, NOW)).toBe(false);
    expect(await listDueCustomReminders(db(), NOW)).toEqual([]);
  });

  it("does not mark a task without a custom reminder", async () => {
    const task = await createTask(db(), { title: "a" });
    expect(await markCustomReminderSent(db(), task.id)).toBe(false);
  });

  it("sets each due flag once", async () => {
    const task = await createTask(db(), { title: "a", dueDate: "2026-12-05" });
    expect(await markTaskReminded(db(), task.id, "dueMorning")).toBe(true);
    expect(await markTaskReminded(db(), task.id, "dueMorning")).toBe(false);
    expect(await getTask(db(), task.id)).toMatchObject({
      dueEveReminded: false,
      dueMorningReminded: true,
      overdueNudged: false,
      resetAt: null,
    });
  });
});

describe("findTasks", () => {
  it("finds by id with or without #", async () => {
    const task = await createTask(db(), { title: "a" });
    for (const query of [task.id, String(task.id), `#${task.id}`]) {
      expect(await findTasks(db(), query)).toEqual([{ task, score: 100 }]);
    }
    expect(await findTasks(db(), "#999")).toEqual([]);
  });

  it("falls back to title search for a bare number that is not an id", async () => {
    await createTask(db(), { title: "Làm đề 2024" });
    expect((await findTasks(db(), "2024")).map((m) => m.task.title)).toEqual(["Làm đề 2024"]);
  });

  it("matches titles ignoring case and Vietnamese diacritics, best first", async () => {
    await createTask(db(), { title: "Đọc sách Toán chương 2" });
    await createTask(db(), { title: "đọc sách" });
    await createTask(db(), { title: "Giặt đồ" });

    const matches = await findTasks(db(), "ĐỌC SÁCH");
    expect(matches.map((m) => [m.task.title, m.score])).toEqual([
      ["đọc sách", 100],
      ["Đọc sách Toán chương 2", 80],
    ]);
    expect((await findTasks(db(), "doc sach"))[0]).toMatchObject({ score: 90 });
    expect((await findTasks(db(), "toan doc"))[0]?.task.title).toBe("Đọc sách Toán chương 2");
    expect((await findTasks(db(), "giặt quần áo đồ"))[0]?.score).toBeLessThan(60);
    expect(await findTasks(db(), "nấu ăn")).toEqual([]);
    expect(await findTasks(db(), "   ")).toEqual([]);
    expect(await findTasks(db(), "!!!")).toEqual([]);
  });

  it("matches decomposed (NFD) input", async () => {
    await createTask(db(), { title: "Ôn tập tiếng Phần Lan" });
    const matches = await findTasks(db(), "tiếng phần lan".normalize("NFD"));
    expect(matches[0]?.score).toBe(80);
  });

  it("excludes done tasks unless asked and honours the limit", async () => {
    const done = await createTask(db(), { title: "bài tập 1" });
    await completeTask(db(), done.id, { doneDate: "2026-12-01" });
    await createTask(db(), { title: "bài tập 2" });
    await createTask(db(), { title: "bài tập 3" });

    expect((await findTasks(db(), "bài tập")).map((m) => m.task.title)).toEqual([
      "bài tập 2",
      "bài tập 3",
    ]);
    expect(await findTasks(db(), "bài tập", { includeDone: true })).toHaveLength(3);
    expect(await findTasks(db(), "bài tập", { limit: 1 })).toHaveLength(1);
    expect(await findTasks(db(), done.id)).toEqual([]);
    expect(await findTasks(db(), done.id, { includeDone: true })).toHaveLength(1);
  });
});

describe("resetOpenTasks", () => {
  it("sets only open tasks aside, keeps every field, and is safe to repeat", async () => {
    const open = await createTask(db(), {
      title: "Nộp bài",
      dueDate: "2026-12-05",
      estimateMinutes: 30,
      remindAt: "2026-12-04T10:00:00.000Z",
    });
    const done = await createTask(db(), { title: "Xong" });
    await completeTask(db(), done.id, { doneDate: "2026-12-01", now: NOW });
    const expired = await createTask(db(), { title: "Hết hạn" });
    await expireTask(db(), expired.id);

    const reset = await resetOpenTasks(db(), NOW);

    expect(reset).toMatchObject([{ id: open.id, status: "reset", resetAt: NOW.toISOString() }]);
    expect(await getTask(db(), open.id)).toMatchObject({
      title: "Nộp bài",
      dueDate: "2026-12-05",
      estimateMinutes: 30,
      remindAt: "2026-12-04T10:00:00.000Z",
      remindSentAt: null,
      status: "reset",
    });
    expect(await getTask(db(), done.id)).toMatchObject({ status: "done", resetAt: null });
    expect(await getTask(db(), expired.id)).toMatchObject({ status: "expired", resetAt: null });
    expect(await listOpenTasks(db())).toEqual([]);
    expect(await listDueCustomReminders(db(), new Date("2026-12-10T00:00:00.000Z"))).toEqual([]);
    expect(await resetOpenTasks(db(), new Date("2026-12-02T00:00:00.000Z"))).toEqual([]);
    expect((await getTask(db(), open.id))!.resetAt).toBe(NOW.toISOString());
  });

  it("cannot be completed or found by id afterwards", async () => {
    const task = await createTask(db(), { title: "Việc cũ" });
    await resetOpenTasks(db(), NOW);
    expect(await completeTask(db(), task.id, { doneDate: "2026-12-01" })).toBeNull();
    expect(await findTasks(db(), task.id, { includeDone: true })).toEqual([]);
    expect(await findTasks(db(), `#${task.id}`)).toEqual([]);
  });
});
