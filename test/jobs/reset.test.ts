// Reset: open tasks are set aside (not deleted) and stop counting everywhere.
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { executeTool } from "../../src/ai";
import {
  completeTask,
  createTask,
  findTasks,
  getSetting,
  getTask,
  listOpenTasks,
  setSetting,
  updateTask,
  type Task,
} from "../../src/db";
import { BOARD_CONTENT_KEY, BOARD_MESSAGE_KEY } from "../../src/jobs/board";
import { loadContext } from "../../src/jobs/context";
import { createRuntime } from "../../src/jobs/runtime";
import { RESET_CONFIRM_TTL_MS } from "../../src/jobs/reset";
import { RESET_DECLINED, RESET_FAILED, renderResetConfirm } from "../../src/logic/reset";
import { helsinki } from "../logic/helpers";
import { AI_TEXT, CHAT, CHECKIN, COACHEE, OWNER, TASKS, createWorld, promptText } from "./harness";

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
});

const GREETING = "Hôm nay có việc gì?";
const statusOf = async (task: Task) => (await getTask(env.DB, task.id))!.status;
const openTitles = async () => (await listOpenTasks(env.DB)).map((task) => task.title);

describe("reset by message", () => {
  it("sets every open task aside, keeps done work, and answers without the model", async () => {
    const world = createWorld();
    const first = await createTask(env.DB, { title: "Đọc chương 3", dueDate: "2026-12-05" });
    const second = await createTask(env.DB, { title: "Nộp bài", dueDate: "2026-11-30" });
    const third = await createTask(env.DB, { title: "Viết luận" });
    const finished = await createTask(env.DB, { title: "Gửi email" });
    await completeTask(env.DB, finished.id, { doneDate: "2026-12-01", now: world.clock.now });

    await world.say(CHAT, "reset");

    for (const task of [first, second, third]) {
      expect(await getTask(env.DB, task.id)).toMatchObject({
        status: "reset",
        resetAt: world.clock.now.toISOString(),
        title: task.title,
        dueDate: task.dueDate,
      });
    }
    expect(await getTask(env.DB, finished.id)).toMatchObject({
      status: "done",
      doneDate: "2026-12-01",
      resetAt: null,
    });
    expect(await listOpenTasks(env.DB)).toEqual([]);
    expect(world.rest.sent(CHAT)).toEqual([`Đã xoá sổ 3 việc cũ. ${GREETING}`]);
    expect(world.ai.requests).toEqual([]);
  });

  it("answers when nothing is open", async () => {
    const world = createWorld();
    await world.say(CHAT, "bắt đầu lại");
    expect(world.rest.sent(CHAT)).toEqual([`Không có việc nào đang mở. ${GREETING}`]);
    expect(world.ai.requests).toEqual([]);
  });

  it("refreshes the board so reset tasks disappear", async () => {
    const world = createWorld();
    await createTask(env.DB, { title: "Việc cũ" });
    await setSetting(env.DB, BOARD_MESSAGE_KEY, "no-such-message");
    await world.say(TASKS, "làm lại từ đầu");
    expect(world.rest.calls.some((call) => call.method === "send" && call.channelId === TASKS)).toBe(
      true,
    );
    const board = await getSetting(env.DB, BOARD_CONTENT_KEY);
    expect(board).not.toBeNull();
    expect(board).not.toContain("Việc cũ");
  });

  it("only resets for her own messages", async () => {
    const world = createWorld();
    const task = await createTask(env.DB, { title: "Đọc sách" });
    await world.say(CHAT, "reset", { from: OWNER });
    expect(await statusOf(task)).toBe("open");
    expect(world.rest.sent(CHAT)).toEqual([AI_TEXT]);
  });

  it("leaves ordinary chat to the model", async () => {
    const world = createWorld();
    const task = await createTask(env.DB, { title: "Đọc sách" });
    await world.say(CHAT, "làm lại bài 3 xong rồi");
    expect(await statusOf(task)).toBe("open");
    expect(world.rest.sent(CHAT)).toEqual([AI_TEXT]);
  });

  it("works in #check-in too, and the message stays a check-in", async () => {
    const world = createWorld();
    await createTask(env.DB, { title: "Đọc sách" });
    await world.say(CHECKIN, "reset");
    expect(world.rest.sent(CHECKIN)).toEqual([`Đã xoá sổ 1 việc cũ. ${GREETING}`]);
  });
});

describe("messages that must not reset", () => {
  it.each(["thôi reset", "never mind, reset", "don't reset", "đừng reset", "cancel reset"])(
    "%j leaves every task open",
    async (text) => {
      const world = createWorld();
      const task = await createTask(env.DB, { title: "Đọc sách" });
      await world.say(CHAT, text);
      expect(await statusOf(task)).toBe("open");
      expect(await getSetting(env.DB, "reset_pending")).toBeNull();
      expect(world.rest.sent(CHAT)).toEqual([AI_TEXT]);
    },
  );

  it("a technical use such as 'reset router' only asks, and resets nothing without a yes", async () => {
    const world = createWorld();
    const task = await createTask(env.DB, { title: "Đọc sách" });
    await world.say(CHAT, "reset router");
    expect(world.rest.sent(CHAT)).toEqual([renderResetConfirm(1)]);
    expect(await statusOf(task)).toBe("open");
    await world.say(CHAT, "router chạy lại rồi nhưng wifi vẫn chậm lắm");
    expect(await statusOf(task)).toBe("open");
    await world.say(CHAT, "ừ");
    expect(await statusOf(task)).toBe("open");
  });
});

describe("doubtful reset asks once", () => {
  async function ask() {
    const world = createWorld();
    const tasks = [
      await createTask(env.DB, { title: "Đọc sách" }),
      await createTask(env.DB, { title: "Viết luận" }),
    ];
    await world.say(CHAT, "làm lại");
    expect(world.rest.sent(CHAT)).toEqual([renderResetConfirm(2)]);
    expect(await openTitles()).toHaveLength(2);
    return { world, tasks };
  }

  it("resets after she says yes", async () => {
    const { world, tasks } = await ask();
    world.clock.now = new Date(world.clock.now.getTime() + 60_000);
    await world.say(CHAT, "ừ");
    expect(world.rest.sent(CHAT)[1]).toBe(`Đã xoá sổ 2 việc cũ. ${GREETING}`);
    for (const task of tasks) expect(await statusOf(task)).toBe("reset");
    expect(world.ai.requests).toEqual([]);
  });

  it.each(["có", "ok", "yes"])("accepts %j as yes", async (answer) => {
    const { world, tasks } = await ask();
    await world.say(CHAT, answer);
    expect(await statusOf(tasks[0]!)).toBe("reset");
  });

  it("keeps everything after she says no, and a later yes does nothing", async () => {
    const { world, tasks } = await ask();
    await world.say(CHAT, "không");
    expect(world.rest.sent(CHAT)[1]).toBe(RESET_DECLINED);
    expect(await openTitles()).toHaveLength(2);
    await world.say(CHAT, "ừ");
    expect(await statusOf(tasks[0]!)).toBe("open");
    expect(world.rest.sent(CHAT)[2]).toBe(AI_TEXT);
  });

  it("does not reset once the question has expired", async () => {
    const { world, tasks } = await ask();
    world.clock.now = new Date(world.clock.now.getTime() + RESET_CONFIRM_TTL_MS + 1000);
    await world.say(CHAT, "ừ");
    expect(await statusOf(tasks[0]!)).toBe("open");
    expect(world.rest.sent(CHAT)[1]).toBe(AI_TEXT);
    expect(await getSetting(env.DB, "reset_pending")).toBeNull();
  });

  it("still works just before it expires", async () => {
    const { world, tasks } = await ask();
    world.clock.now = new Date(world.clock.now.getTime() + RESET_CONFIRM_TTL_MS - 1000);
    await world.say(CHAT, "ừ");
    expect(await statusOf(tasks[0]!)).toBe("reset");
  });

  it("drops the question when she writes something else", async () => {
    const { world, tasks } = await ask();
    await world.say(CHAT, "hôm nay tôi vẽ xong rồi");
    expect(world.rest.sent(CHAT)[1]).toBe(AI_TEXT);
    await world.say(CHAT, "ừ");
    expect(await statusOf(tasks[0]!)).toBe("open");
  });

  it("ignores a yes in another channel", async () => {
    const { world, tasks } = await ask();
    await world.say(TASKS, "ừ");
    expect(await statusOf(tasks[0]!)).toBe("open");
    await world.say(CHAT, "ừ");
    expect(await statusOf(tasks[0]!)).toBe("reset");
  });

  it("treats a withdrawal as no, even when it mentions reset", async () => {
    const { world, tasks } = await ask();
    await world.say(CHAT, "thôi reset");
    expect(world.rest.sent(CHAT)[1]).toBe(RESET_DECLINED);
    expect(await statusOf(tasks[0]!)).toBe("open");
    expect(await getSetting(env.DB, "reset_pending")).toBeNull();
  });

  it.each(["rồi", "được"])("accepts %j as yes", async (answer) => {
    const { world, tasks } = await ask();
    await world.say(CHAT, answer);
    expect(await statusOf(tasks[0]!)).toBe("reset");
  });

  it("does not ask when nothing is open", async () => {
    const world = createWorld();
    await world.say(CHAT, "làm lại");
    expect(world.rest.sent(CHAT)).toEqual([AI_TEXT]);
    expect(await getSetting(env.DB, "reset_pending")).toBeNull();
  });

  it("a clear command during the question resets without a second ask", async () => {
    const { world, tasks } = await ask();
    await world.say(CHAT, "reset");
    expect(await statusOf(tasks[0]!)).toBe("reset");
    expect(await getSetting(env.DB, "reset_pending")).toBeNull();
  });
});

describe("when the reset fails", () => {
  it("tells her to send it again instead of staying silent", async () => {
    const flaky = new Proxy(env.DB, {
      get(target, property) {
        if (property === "prepare") {
          return (sql: string) => {
            if (sql.includes("SET status = 'reset'")) throw new Error("boom");
            return target.prepare(sql);
          };
        }
        const value = Reflect.get(target, property) as unknown;
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const world = createWorld({ DB: flaky });
    const task = await createTask(env.DB, { title: "Đọc sách" });
    await world.say(CHAT, "reset");
    expect(world.rest.sent(CHAT)).toEqual([RESET_FAILED]);
    expect(await statusOf(task)).toBe("open");
  });
});

describe("reset tasks no longer count", () => {
  it("sends no custom reminder, deadline reminder, or overdue nudge for them", async () => {
    const world = createWorld();
    const remind = await createTask(env.DB, {
      title: "Gọi điện",
      remindAt: helsinki("2026-12-01", "15:00"),
    });
    const due = await createTask(env.DB, { title: "Nộp bài", dueDate: "2026-12-02" });
    const late = await createTask(env.DB, { title: "Việc quá hạn", dueDate: "2026-11-28" });
    world.at("2026-12-01", "13:00");
    await world.say(CHAT, "reset");
    world.rest.calls.length = 0;

    for (const time of ["15:00", "15:05", "18:00", "21:00"]) {
      await world.tick("2026-12-01", time);
    }
    await world.tick("2026-12-02", "09:00");

    const text = world.rest.sent(CHECKIN).join("\n");
    expect(text).not.toContain("Gọi điện");
    expect(text).not.toContain("Nộp bài");
    expect(text).not.toContain("Việc quá hạn");
    // Her reminder time was cancelled with the task: it was never marked as sent.
    expect(await getTask(env.DB, remind.id)).toMatchObject({ status: "reset", remindSentAt: null });
    expect(await getTask(env.DB, due.id)).toMatchObject({ dueEveReminded: false });
    expect(await getTask(env.DB, late.id)).toMatchObject({ overdueNudged: false });
  });

  it("drops the committed task from the next progress question", async () => {
    const world = createWorld();
    const task = await createTask(env.DB, { title: "Viết luận" });
    const now = helsinki("2026-12-01", "13:00");
    await executeTool(
      "commit_task",
      { task: String(task.id), finish_by: "17:00" },
      { db: env.DB, timeZone: "Europe/Helsinki", now },
    );
    world.at("2026-12-01", "13:00");
    await world.say(CHAT, "reset");
    expect(await getSetting(env.DB, "progress_commitment")).toBeNull();

    await world.tick("2026-12-01", "15:00");
    const sent = world.rest.sent(CHECKIN);
    expect(sent[0]).toMatch(/^15:00\. /);
    expect(sent.join("\n")).not.toContain("Viết luận");
  });

  it("does not turn them into a missed standing task", async () => {
    const world = createWorld();
    await world.tick("2026-12-01", "09:00");
    await world.tick("2026-12-01", "21:00");
    world.at("2026-12-02", "08:00");
    await world.say(CHAT, "reset");
    world.rest.calls.length = 0;

    await world.tick("2026-12-02", "09:00");
    expect(world.rest.sent(CHECKIN).join("\n")).not.toContain("Hôm qua chưa xong");
  });

  it("forgets a yesterday-missed question that was waiting to be sent", async () => {
    const world = createWorld();
    await setSetting(env.DB, "standing_missed:2026-12-01", JSON.stringify(["Vẽ"]));
    await world.say(CHAT, "reset");
    expect(await getSetting(env.DB, "standing_missed:2026-12-01")).toBeNull();
  });

  it("leaves them out of the weekly summary context", async () => {
    const world = createWorld();
    await createTask(env.DB, { title: "Việc cũ quá hạn", dueDate: "2026-11-30" });
    const kept = await createTask(env.DB, { title: "Việc xong tuần này" });
    await completeTask(env.DB, kept.id, { doneDate: "2026-12-01", now: world.clock.now });
    await world.say(CHAT, "reset");
    await world.tick("2026-12-06", "21:30");
    const prompt = promptText(world.ai.requests[0]!);
    expect(prompt).toContain("Việc xong tuần này");
    expect(prompt).not.toContain("Việc cũ quá hạn");
  });

  it("hides them from lists, search, completion and the AI context", async () => {
    const world = createWorld();
    const task = await createTask(env.DB, { title: "Việc bí mật xyz" });
    await world.say(CHAT, "reset");
    const now = helsinki("2026-12-01", "12:30");

    expect(await findTasks(env.DB, "Việc bí mật xyz")).toEqual([]);
    expect(await findTasks(env.DB, String(task.id), { includeDone: true })).toEqual([]);
    for (const [name, input] of [
      ["complete_task", { task: String(task.id) }],
      ["complete_task", { task: "Việc bí mật xyz" }],
      ["update_task", { task: String(task.id), estimate_minutes: 10 }],
      ["set_reminder", { task: String(task.id), time: "16:00" }],
    ] as const) {
      const outcome = await executeTool(name, input, {
        db: env.DB,
        timeZone: "Europe/Helsinki",
        now,
      });
      expect(outcome.isError).toBe(true);
    }
    expect(await statusOf(task)).toBe("reset");
    const list = await executeTool(
      "list_tasks",
      {},
      { db: env.DB, timeZone: "Europe/Helsinki", now },
    );
    expect(JSON.parse(list.content).total).toBe(0);

    const context = await loadContext({ ...createRuntime(world.env, world.deps), now });
    const openSection = context.split("## Việc chưa xong")[1]!.split("##")[0]!;
    expect(openSection).not.toContain("Việc bí mật xyz");
    expect(context).toContain("## Đã reset");
    expect(context).toContain("1 việc cũ bị xoá sổ");
  });

  it("drops the reset note from the AI context after two weeks", async () => {
    const world = createWorld();
    await createTask(env.DB, { title: "Việc cũ" });
    await world.say(CHAT, "reset");
    const later = helsinki("2026-12-20", "12:00");
    const context = await loadContext({ ...createRuntime(world.env, world.deps), now: later });
    expect(context).not.toContain("## Đã reset");
  });
});

describe("work after a reset", () => {
  it("a new task is reminded, listed and finished as usual", async () => {
    const world = createWorld();
    await createTask(env.DB, { title: "Việc cũ" });
    await world.say(CHAT, "reset");
    const fresh = await createTask(env.DB, {
      title: "Việc mới",
      dueDate: "2026-12-01",
      remindAt: helsinki("2026-12-01", "15:00"),
    });
    world.rest.calls.length = 0;

    await world.tick("2026-12-01", "15:00");
    expect(world.rest.sent(CHECKIN).join("\n")).toContain(`#${fresh.id} Việc mới`);
    expect(await openTitles()).toEqual(["Việc mới"]);
    const done = await executeTool(
      "complete_task",
      { task: "Việc mới" },
      { db: env.DB, timeZone: "Europe/Helsinki", now: helsinki("2026-12-01", "15:10") },
    );
    expect(JSON.parse(done.content)).toMatchObject({ status: "completed" });
  });

  it("a second reset only touches what was added since", async () => {
    const world = createWorld();
    const old = await createTask(env.DB, { title: "Việc cũ" });
    await world.say(CHAT, "reset");
    const resetAt = (await getTask(env.DB, old.id))!.resetAt;
    world.clock.now = new Date(world.clock.now.getTime() + 3_600_000);
    await createTask(env.DB, { title: "Việc mới" });
    await world.say(CHAT, "reset");
    expect((await getTask(env.DB, old.id))!.resetAt).toBe(resetAt);
    expect(await openTitles()).toEqual([]);
  });
});

describe("standing tasks around a reset", () => {
  const standing = async (date: string) =>
    (await listOpenTasks(env.DB)).filter((task) => task.dueDate === date).map((task) => task.title);

  it("does not put them back the same day, but creates them the next morning", async () => {
    const world = createWorld();
    await world.tick("2026-12-01", "09:00");
    expect(await standing("2026-12-01")).toEqual(expect.arrayContaining(["Vẽ", "Học tiếng Phần"]));

    world.at("2026-12-01", "09:30");
    await world.say(CHAT, "reset");
    expect(await listOpenTasks(env.DB)).toEqual([]);

    for (const time of ["12:00", "14:00", "15:00", "18:00", "21:00"]) {
      await world.tick("2026-12-01", time);
    }
    expect(await listOpenTasks(env.DB)).toEqual([]);

    await world.tick("2026-12-02", "09:00");
    expect((await standing("2026-12-02")).sort()).toEqual(["Học tiếng Phần", "Vẽ"]);
    expect(await standing("2026-12-01")).toEqual([]);
  });

  it("creates them the next morning after a sick pause moved today's rows and she reset", async () => {
    const world = createWorld();
    await world.tick("2026-12-01", "09:00");
    world.at("2026-12-01", "10:00");
    await executeTool(
      "pause_schedule",
      { reason: "sick" },
      { db: env.DB, timeZone: "Europe/Helsinki", now: world.clock.now },
    );
    // The pause moved both rows to tomorrow.
    expect(await standing("2026-12-02")).toHaveLength(2);
    await world.say(CHAT, "reset");
    expect(await listOpenTasks(env.DB)).toEqual([]);

    await world.tick("2026-12-02", "09:00");
    expect((await standing("2026-12-02")).sort()).toEqual(["Học tiếng Phần", "Vẽ"]);
  });

  it("creates them at the first job after a crisis pause that still covers 09:00, and a reset", async () => {
    const world = createWorld();
    await world.tick("2026-12-01", "09:00");
    world.at("2026-12-01", "09:30");
    await executeTool(
      "pause_schedule",
      { reason: "crisis" },
      { db: env.DB, timeZone: "Europe/Helsinki", now: world.clock.now },
    );
    await world.say(CHAT, "reset");
    // The pause runs until 09:30, so the 09:00 job does not run; 12:00 is the first job after it.
    await world.tick("2026-12-02", "09:00");
    expect(await standing("2026-12-02")).toEqual([]);
    await world.tick("2026-12-02", "12:00");
    expect((await standing("2026-12-02")).sort()).toEqual(["Học tiếng Phần", "Vẽ"]);
  });

  it("creates them the next morning when a row's deadline was moved to it before the reset", async () => {
    const world = createWorld();
    await world.tick("2026-12-01", "09:00");
    const rows = await listOpenTasks(env.DB);
    for (const row of rows) await updateTask(env.DB, row.id, { dueDate: "2026-12-02" });
    world.at("2026-12-01", "09:30");
    await world.say(CHAT, "reset");
    await world.tick("2026-12-02", "09:00");
    expect((await standing("2026-12-02")).sort()).toEqual(["Học tiếng Phần", "Vẽ"]);
  });

  it("holds back today's rows when she resets before the first cron of the day", async () => {
    const world = createWorld();
    world.at("2026-12-01", "08:00");
    await world.say(CHAT, "reset");
    await world.tick("2026-12-01", "09:00");
    expect(await listOpenTasks(env.DB)).toEqual([]);
    await world.tick("2026-12-02", "09:00");
    expect(await standing("2026-12-02")).toHaveLength(2);
  });

  it("includes the school task from 2027-01-06 only", async () => {
    const world = createWorld();
    world.at("2027-01-06", "08:00");
    await world.say(CHAT, "reset");
    await world.tick("2027-01-06", "09:00");
    expect(await listOpenTasks(env.DB)).toEqual([]);
    await world.tick("2027-01-07", "09:00");
    expect((await standing("2027-01-07")).sort()).toEqual([
      "Bài trên trường công",
      "Học tiếng Phần",
      "Vẽ",
    ]);
  });

  it("a standing row she adds again after the reset stays", async () => {
    const world = createWorld();
    await world.tick("2026-12-01", "09:00");
    world.at("2026-12-01", "09:30");
    await world.say(CHAT, "reset");
    await createTask(env.DB, { title: "Vẽ", dueDate: "2026-12-01" });
    await world.tick("2026-12-01", "12:00");
    expect(await standing("2026-12-01")).toEqual(["Vẽ"]);
  });
});

describe("pause and reset", () => {
  it("leaves the pause running and does not push for work", async () => {
    const world = createWorld();
    await createTask(env.DB, { title: "Nộp bài", dueDate: "2026-11-30" });
    world.at("2026-12-01", "10:00");
    await executeTool(
      "pause_schedule",
      { reason: "crisis" },
      { db: env.DB, timeZone: "Europe/Helsinki", now: world.clock.now },
    );
    const before = await getSetting(env.DB, "schedule_pause");
    await world.say(CHAT, "reset");

    expect(world.rest.sent(CHAT)).toEqual(["Đã xoá sổ 1 việc cũ. Có việc mới thì báo."]);
    expect(await getSetting(env.DB, "schedule_pause")).toBe(before);
    await world.tick("2026-12-01", "15:00");
    expect(world.rest.sent(CHECKIN)).toEqual([]);
  });

  it("a reminder held by the pause is cancelled with its task", async () => {
    const world = createWorld();
    const task = await createTask(env.DB, {
      title: "Uống thuốc",
      remindAt: helsinki("2026-12-01", "15:00"),
    });
    world.at("2026-12-01", "10:00");
    await executeTool(
      "pause_schedule",
      { reason: "sick" },
      { db: env.DB, timeZone: "Europe/Helsinki", now: world.clock.now },
    );
    await world.say(CHAT, "reset");
    await world.tick("2026-12-02", "15:00");
    await world.tick("2026-12-03", "15:00");
    expect(world.rest.sent(CHECKIN).join("\n")).not.toContain("Uống thuốc");
    expect((await getTask(env.DB, task.id))!.status).toBe("reset");
  });
});

describe("streak and history", () => {
  it("keeps done work and its streak days", async () => {
    const world = createWorld();
    const done = await createTask(env.DB, { title: "Xong rồi" });
    await completeTask(env.DB, done.id, { doneDate: "2026-12-01", now: world.clock.now });
    await createTask(env.DB, { title: "Chưa xong" });
    await world.say(CHAT, "reset");
    expect(await getTask(env.DB, done.id)).toMatchObject({ status: "done", doneDate: "2026-12-01" });
    const { listActivityDates } = await import("../../src/db");
    expect(await listActivityDates(env.DB, COACHEE, { to: "2026-12-01" })).toEqual(["2026-12-01"]);
  });
});
