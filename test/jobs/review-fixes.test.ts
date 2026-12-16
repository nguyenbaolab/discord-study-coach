// Review follow-ups: pause, one standing task per day, committed progress, noon retry.
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { executeTool } from "../../src/ai";
import { claimJob, createTask, getTask, listActivityDates, listOpenTasks, setSetting, updateTask } from "../../src/db";
import { addDays, clockForCron } from "../../src/logic";
import { helsinki } from "../logic/helpers";
import { CHECKIN, COACHEE, WEEKLY, createWorld, promptText } from "./harness";

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
});

const draws = () =>
  listOpenTasks(env.DB).then((tasks) =>
    tasks.filter((task) => task.title.normalize("NFC").toLowerCase() === "vẽ"),
  );

describe("pause", () => {
  it("stops progress checks and overdue reminders, and moves deadlines when she is sick", async () => {
    const world = createWorld();
    const late = await createTask(env.DB, { title: "Nộp bài", dueDate: "2026-11-30" });
    const today = await createTask(env.DB, { title: "Vẽ", dueDate: "2026-12-01" });
    const yesterday = await createTask(env.DB, { title: "Vẽ", dueDate: "2026-11-30" });
    const later = await createTask(env.DB, { title: "Viết luận", dueDate: "2026-12-10" });
    const now = helsinki("2026-12-01", "10:00");
    const paused = await executeTool(
      "pause_schedule",
      { reason: "sick" },
      { db: env.DB, timeZone: "Europe/Helsinki", now },
    );
    expect(JSON.parse(paused.content).deadlines_moved).toBe(3);
    expect(await getTask(env.DB, later.id)).toMatchObject({ dueDate: "2026-12-10" });
    expect(await getTask(env.DB, late.id)).toMatchObject({ dueDate: "2026-12-02" });
    const openDraw = await draws();
    expect(openDraw).toHaveLength(1);
    expect(openDraw[0]).toMatchObject({ dueDate: "2026-12-02" });
    const other =
      openDraw[0]!.id === today.id ? yesterday.id : today.id;
    expect((await getTask(env.DB, other))?.status).toBe("expired");

    for (const time of ["12:00", "15:00", "18:00", "21:00"]) {
      await world.tick("2026-12-01", time);
    }
    expect(world.rest.sent(CHECKIN)).toEqual([]);
  });

  it("stops the same messages for 24 hours of crisis and leaves deadlines", async () => {
    const world = createWorld();
    const task = await createTask(env.DB, { title: "Nộp bài", dueDate: "2026-11-30" });
    const now = helsinki("2026-12-01", "10:00");
    await executeTool(
      "pause_schedule",
      { reason: "crisis" },
      { db: env.DB, timeZone: "Europe/Helsinki", now },
    );
    expect(await getTask(env.DB, task.id)).toMatchObject({ dueDate: "2026-11-30", status: "open" });
    await world.tick("2026-12-01", "15:00");
    await world.tick("2026-12-01", "15:10");
    expect(world.rest.sent(CHECKIN)).toEqual([]);

    await setSetting(
      env.DB,
      "schedule_pause",
      JSON.stringify({ kind: "crisis", until: "2020-01-01T00:00:00.000Z" }),
      now,
    );
    await world.tick("2026-12-01", "18:00");
    expect(world.rest.sent(CHECKIN)[0]).toContain("18:00.");
  });
});

describe("standing tasks", () => {
  it("keeps one open row per day and completes today's drawing", async () => {
    const world = createWorld();
    let date = "2026-12-01";
    const ids: number[] = [];
    for (let day = 0; day < 7; day++) {
      const task = await createTask(env.DB, { title: "Vẽ", dueDate: date });
      await createTask(env.DB, { title: "Học tiếng Phần", dueDate: date });
      ids.push(task.id);
      date = addDays(date, 1);
    }
    const now = helsinki("2026-12-07", "10:00");
    const done = await executeTool(
      "complete_task",
      { task: "xong vẽ" },
      { db: env.DB, timeZone: "Europe/Helsinki", now },
    );
    expect(JSON.parse(done.content)).toMatchObject({ status: "completed", task: { id: ids[6] } });

    await world.tick("2026-12-07", "09:00");
    const openDraw = await draws();
    expect(openDraw).toEqual([]);
    const finnish = (await listOpenTasks(env.DB)).filter((task) => task.title === "Học tiếng Phần");
    expect(finnish).toMatchObject([{ dueDate: "2026-12-07" }]);
    expect(await listActivityDates(env.DB, COACHEE)).toEqual(["2026-12-07"]);
    expect((await getTask(env.DB, ids[0]!))?.status).toBe("expired");
  });

  it("adopts an existing drawing instead of inserting another", async () => {
    const world = createWorld();
    const lower = await createTask(env.DB, { title: "vẽ", dueDate: "2026-12-01" });
    const undated = await createTask(env.DB, { title: "Vẽ" });
    await world.tick("2026-12-01", "09:00");
    const open = await draws();
    expect(open).toMatchObject([{ id: lower.id, dueDate: "2026-12-01" }]);
    expect((await getTask(env.DB, undated.id))?.status).toBe("expired");
  });

  it("adopts an undated drawing and does not create a second one after it is done", async () => {
    const world = createWorld();
    const undated = await createTask(env.DB, { title: "Vẽ" });
    await world.tick("2026-12-01", "09:00");
    expect(await getTask(env.DB, undated.id)).toMatchObject({ dueDate: "2026-12-01", status: "open" });
    await executeTool(
      "complete_task",
      { task: String(undated.id) },
      { db: env.DB, timeZone: "Europe/Helsinki", now: helsinki("2026-12-01", "10:00") },
    );
    await world.tick("2026-12-01", "12:00");
    expect(await draws()).toEqual([]);
  });

  it("creates the task when a standing claim was left behind", async () => {
    const world = createWorld();
    await claimJob(env.DB, "standing:2026-12-01:draw", helsinki("2026-12-01", "08:50"));
    await world.tick("2026-12-01", "09:00");
    expect(await draws()).toMatchObject([{ title: "Vẽ", dueDate: "2026-12-01" }]);
  });

  it("does not create a drawing over a claim that is still fresh", async () => {
    const world = createWorld();
    await claimJob(env.DB, "standing:2026-12-01:draw", helsinki("2026-12-01", "08:59"));
    await world.tick("2026-12-01", "09:00");
    expect(await draws()).toEqual([]);
  });
});

describe("committed progress and the noon retry", () => {
  it("asks about the committed task at the next progress check", async () => {
    const world = createWorld();
    const task = await createTask(env.DB, { title: "Vẽ phác" });
    await executeTool(
      "commit_task",
      { task: "Vẽ phác", finish_by: "16:00" },
      { db: env.DB, timeZone: "Europe/Helsinki", now: helsinki("2026-12-01", "10:00") },
    );
    await world.tick("2026-12-01", "15:00");
    expect(world.rest.sent(CHECKIN)[0]).toContain(`Việc #${task.id} Vẽ phác, chốt xong lúc 16:00`);
    await executeTool(
      "complete_task",
      { task: String(task.id) },
      { db: env.DB, timeZone: "Europe/Helsinki", now: helsinki("2026-12-01", "16:00") },
    );
    await world.tick("2026-12-01", "18:00");
    expect(world.rest.sent(CHECKIN)[1]).not.toContain("Vẽ phác");
  });

  it("retries the noon question after a failed send and not later in the lunch break", async () => {
    const world = createWorld();
    world.rest.fail("send", CHECKIN);
    await world.tick("2026-12-01", "12:00");
    expect(world.rest.sent(CHECKIN)).toEqual([]);
    await world.tick("2026-12-01", "12:10");
    expect(world.rest.sent(CHECKIN)).toHaveLength(1);
    expect(world.rest.sent(CHECKIN)[0]).toContain("12:00.");
    await world.tick("2026-12-01", "13:00");
    expect(world.rest.sent(CHECKIN)).toHaveLength(1);
  });

  it("still sends the 09:00 lock when the old morning key was already claimed", async () => {
    const world = createWorld();
    await claimJob(env.DB, "checkin-morning:2026-12-01", helsinki("2026-12-01", "08:00"));
    await world.tick("2026-12-01", "09:00");
    expect(world.rest.sent(CHECKIN)[0]).toContain("Chốt việc hôm nay");
  });

  it("drops a commitment from a previous day", async () => {
    const world = createWorld();
    await createTask(env.DB, { title: "Vẽ phác" });
    await executeTool(
      "commit_task",
      { task: "Vẽ phác", finish_by: "16:00" },
      { db: env.DB, timeZone: "Europe/Helsinki", now: helsinki("2026-12-01", "10:00") },
    );
    await world.tick("2026-12-09", "15:00");
    expect(world.rest.sent(CHECKIN)[0]).not.toContain("chốt xong lúc");
  });
});

describe("review recheck", () => {
  it("does not let a later sick report shorten a crisis pause", async () => {
    const world = createWorld();
    const task = await createTask(env.DB, { title: "Nộp bài", dueDate: "2026-12-01" });
    await executeTool(
      "pause_schedule",
      { reason: "crisis" },
      { db: env.DB, timeZone: "Europe/Helsinki", now: helsinki("2026-12-01", "22:00") },
    );
    const sick = await executeTool(
      "pause_schedule",
      { reason: "sick" },
      { db: env.DB, timeZone: "Europe/Helsinki", now: helsinki("2026-12-01", "22:10") },
    );
    expect(JSON.parse(sick.content)).toMatchObject({ reason: "crisis", deadlines_moved: 0 });
    expect(await getTask(env.DB, task.id)).toMatchObject({ dueDate: "2026-12-01", status: "open" });
    await world.tick("2026-12-02", "09:00");
    await world.tick("2026-12-02", "12:00");
    expect(world.rest.sent(CHECKIN)).toEqual([]);
  });

  it("holds custom reminders and the weekly summary during a pause", async () => {
    const world = createWorld();
    await createTask(env.DB, {
      title: "Gọi lại",
      remindAt: helsinki("2026-12-01", "15:00"),
    });
    await createTask(env.DB, { title: "Bài luận", dueDate: "2026-12-01" });
    await executeTool(
      "pause_schedule",
      { reason: "crisis" },
      { db: env.DB, timeZone: "Europe/Helsinki", now: helsinki("2026-12-01", "10:00") },
    );
    await world.tick("2026-12-01", "15:00");
    await world.tick("2026-12-01", "21:00");
    const sent = world.rest.sent(CHECKIN).join("\n");
    expect(sent).not.toContain("Đến giờ đã hẹn");
    expect(sent).not.toContain("Giờ đã chốt");

    const sunday = createWorld();
    await executeTool(
      "pause_schedule",
      { reason: "crisis" },
      { db: env.DB, timeZone: "Europe/Helsinki", now: helsinki("2026-12-06", "21:00") },
    );
    await sunday.tick("2026-12-06", "21:30");
    expect(sunday.rest.sent(WEEKLY)).toEqual([]);
    expect(sunday.rest.sent(CHECKIN).join("\n")).not.toContain("Tuần sau giữ lại");
  });

  it("does not recreate a daily task that was postponed the same day", async () => {
    const world = createWorld();
    await world.tick("2026-12-01", "09:00");
    const open = await listOpenTasks(env.DB);
    const draw = open.find((task) => task.title === "Vẽ");
    const finnish = open.find((task) => task.title === "Học tiếng Phần");
    expect(draw).toBeDefined();
    expect(finnish).toBeDefined();
    await updateTask(env.DB, draw!.id, { dueDate: "2026-12-02" });
    await updateTask(env.DB, finnish!.id, { dueDate: null });
    await world.tick("2026-12-01", "12:00");
    const after = await listOpenTasks(env.DB);
    expect(after.filter((task) => task.title === "Vẽ")).toEqual([
      expect.objectContaining({ id: draw!.id, dueDate: "2026-12-02" }),
    ]);
    expect(after.filter((task) => task.title === "Học tiếng Phần")).toEqual([
      expect.objectContaining({ id: finnish!.id, dueDate: null }),
    ]);
  });

  it("moves a duplicate reminder onto the daily task that stays open", async () => {
    const world = createWorld();
    await world.tick("2026-12-01", "09:00");
    const extra = await createTask(env.DB, {
      title: "Vẽ",
      dueDate: "2026-12-01",
      remindAt: helsinki("2026-12-01", "17:00"),
    });
    await world.tick("2026-12-01", "12:00");
    expect((await getTask(env.DB, extra.id))?.status).toBe("expired");
    const open = await draws();
    expect(open).toHaveLength(1);
    expect(open[0]!.remindAt).toBe(helsinki("2026-12-01", "17:00").toISOString());
    await world.tick("2026-12-01", "17:00");
    expect(world.rest.sent(CHECKIN).join("\n")).toContain(`• #${open[0]!.id} Vẽ — hạn`);
  });

  it("does not adopt Vé as the drawing task", async () => {
    const world = createWorld();
    const ticket = await createTask(env.DB, { title: "Vé" });
    await world.tick("2026-12-01", "09:00");
    expect(await getTask(env.DB, ticket.id)).toMatchObject({
      title: "Vé",
      dueDate: null,
      status: "open",
    });
    expect(await draws()).toMatchObject([{ title: "Vẽ", dueDate: "2026-12-01" }]);
  });

  it("keeps a late cron on the wall clock, so lunch does not send the reminder or a late noon question", async () => {
    const wall = helsinki("2026-12-01", "12:06");
    expect(clockForCron(helsinki("2026-12-01", "11:55").getTime(), wall).toISOString()).toBe(
      wall.toISOString(),
    );
    const world = createWorld();
    await createTask(env.DB, { title: "Gọi lại", remindAt: helsinki("2026-12-01", "11:55") });
    await world.tick("2026-12-01", "12:06");
    const atNoon = world.rest.sent(CHECKIN).join("\n");
    expect(atNoon).toContain("12:00.");
    expect(atNoon).not.toContain("Gọi lại");
    await world.tick("2026-12-01", "12:24");
    expect(world.rest.sent(CHECKIN).filter((message) => message.startsWith("12:00."))).toHaveLength(1);
    expect(world.rest.sent(CHECKIN).join("\n")).not.toContain("Gọi lại");
  });

  it("asks why yesterday was missed and still lists that task in the weekly summary", async () => {
    const world = createWorld();
    const missed = await createTask(env.DB, { title: "Vẽ", dueDate: "2026-11-30" });
    await world.tick("2026-12-01", "09:00");
    expect(world.rest.sent(CHECKIN).join("\n")).toContain("Hôm qua chưa xong Vẽ. Vì sao?");
    expect((await getTask(env.DB, missed.id))?.status).toBe("expired");
    await world.tick("2026-12-06", "21:30");
    expect(promptText(world.ai.requests[0]!)).toContain("không xong 2026-11-30");
  });
});

describe("reminders across a pause or a new day", () => {
  const context = (date: string, time: string) => ({
    db: env.DB,
    timeZone: "Europe/Helsinki",
    now: helsinki(date, time),
  });

  it("moves reminders inside a sick pause to the same time next day", async () => {
    const world = createWorld();
    const task = await createTask(env.DB, {
      title: "Nộp bài",
      remindAt: helsinki("2026-12-01", "15:00"),
    });
    await executeTool("pause_schedule", { reason: "sick" }, context("2026-12-01", "10:00"));
    // Set while she is already sick.
    const added = await createTask(env.DB, {
      title: "Gọi lại",
      remindAt: helsinki("2026-12-01", "16:00"),
    });
    await world.tick("2026-12-01", "15:00");
    await world.tick("2026-12-01", "16:00");
    await world.tick("2026-12-02", "00:00");
    expect(world.rest.sent(CHECKIN)).toEqual([]);
    expect((await getTask(env.DB, task.id))?.remindAt).toBe(
      helsinki("2026-12-02", "15:00").toISOString(),
    );
    expect((await getTask(env.DB, added.id))?.remindAt).toBe(
      helsinki("2026-12-02", "16:00").toISOString(),
    );
    await world.tick("2026-12-02", "15:00");
    expect(world.rest.sent(CHECKIN).join("\n")).toContain(`• #${task.id} Nộp bài`);
  });

  it("does not release a backlog when a crisis pause ends", async () => {
    const world = createWorld();
    await createTask(env.DB, { title: "Nộp bài", remindAt: helsinki("2026-12-01", "23:00") });
    await executeTool("pause_schedule", { reason: "crisis" }, context("2026-12-01", "22:00"));
    await world.tick("2026-12-01", "23:00");
    await world.tick("2026-12-02", "22:00");
    expect(world.rest.sent(CHECKIN).join("\n")).not.toContain("Nộp bài");
    await world.tick("2026-12-02", "23:00");
    expect(world.rest.sent(CHECKIN).join("\n")).toContain("Nộp bài");
  });

  it.each([{ date: "2026-12-02" }, {}])(
    "keeps a daily task reminder for a later day past the 09:00 expiry (%o)",
    async (day) => {
    const world = createWorld();
    await world.tick("2026-12-01", "09:00");
    const old = (await draws())[0]!;
    await executeTool(
      "set_reminder",
      { task: String(old.id), time: "15:00", ...day },
      context("2026-12-01", "16:00"),
    );
    await world.tick("2026-12-02", "09:00");
    expect((await getTask(env.DB, old.id))?.status).toBe("expired");
    const fresh = (await draws())[0]!;
    expect(fresh).toMatchObject({
      dueDate: "2026-12-02",
      remindAt: helsinki("2026-12-02", "15:00").toISOString(),
    });
    await world.tick("2026-12-02", "15:00");
    expect(world.rest.sent(CHECKIN).join("\n")).toContain(`• #${fresh.id} Vẽ`);
    },
  );

  it("keeps the old row open while today's row holds an earlier reminder", async () => {
    const world = createWorld();
    const old = await createTask(env.DB, {
      title: "Vẽ",
      dueDate: "2026-12-01",
      remindAt: helsinki("2026-12-02", "17:00"),
    });
    await createTask(env.DB, {
      title: "Vẽ",
      dueDate: "2026-12-02",
      remindAt: helsinki("2026-12-02", "10:00"),
    });
    await world.tick("2026-12-02", "09:00");
    await world.tick("2026-12-02", "10:00");
    await world.tick("2026-12-02", "15:00");
    expect((await getTask(env.DB, old.id))?.status).toBe("expired");
    expect((await draws())[0]?.remindAt).toBe(helsinki("2026-12-02", "17:00").toISOString());
  });
});
