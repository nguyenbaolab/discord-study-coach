// Luồng cron: check-in, nhắc hạn, chống trùng, lượt rỗng.
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  addCheckin,
  createTask,
  getRecentMessages,
  getSetting,
  getTask,
  listOpenTasks,
  setSetting,
  type NewTask,
} from "../../src/db";
import { BOARD_CONTENT_KEY, BOARD_MESSAGE_KEY } from "../../src/jobs/board";
import { runScheduled } from "../../src/jobs/scheduled";
import { renderBoard, topSuggestions } from "../../src/logic";
import { errorReply } from "../ai/fake";
import { helsinki } from "../logic/helpers";
import {
  AI_TEXT,
  CHECKIN,
  COACHEE,
  TASKS,
  createWorld,
  promptText,
  testEnv,
} from "./harness";

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
});

const task = (title: string, fields: Omit<NewTask, "title"> = {}) =>
  createTask(env.DB, { ...fields, title });

describe("check-in sáng", () => {
  it("gửi lời chào của AI kèm nhắc hạn, bật cờ và cập nhật bảng việc ghim", async () => {
    const world = createWorld();
    const today = await task("Nộp bài luận", { dueDate: "2026-12-01" });
    const later = await task("Đọc sách", { dueDate: "2026-12-10" });

    await world.tick("2026-12-01", "08:00");

    const [message, ...others] = world.rest.sent(CHECKIN);
    expect(others).toEqual([]);
    expect(message!.startsWith(`${AI_TEXT}\n\n☀️`)).toBe(true);
    expect(message).toContain(`• #${today.id} Nộp bài luận`);
    expect(message).not.toContain("Đọc sách");
    expect(await getTask(env.DB, today.id)).toMatchObject({ dueMorningReminded: true });
    expect(await getTask(env.DB, later.id)).toMatchObject({ dueMorningReminded: false });
    expect(world.ai.requests.map((r) => r.model)).toEqual(["claude-haiku-5-5"]);

    const board = world.rest.calls.filter((c) => c.channelId === TASKS);
    expect(board.map((c) => c.method)).toEqual(["send", "pin"]);
    expect(await getSetting(env.DB, BOARD_MESSAGE_KEY)).toBe(board[0]!.messageId);

    const stored = await getRecentMessages(env.DB, { channelId: CHECKIN });
    expect(stored).toMatchObject([{ isBot: true, content: message }]);
    expect(world.gatewayCalls).toEqual(["gateway https://gateway/ensure"]);
  });

  it.each([
    ["thứ Bảy", "2026-12-05"],
    ["Chủ nhật", "2026-12-06"],
  ])("chạy cả vào %s, nhắc việc đến hạn hôm đó", async (_name, date) => {
    const world = createWorld();
    const due = await task("Ôn từ vựng", { dueDate: date });

    await world.tick(date, "08:00");

    expect(world.rest.sent(CHECKIN)).toHaveLength(1);
    expect(world.rest.sent(CHECKIN)[0]).toContain(`• #${due.id} Ôn từ vựng`);
    expect(await getTask(env.DB, due.id)).toMatchObject({ dueMorningReminded: true });
    expect(promptText(world.ai.requests[0]!)).toContain("1. Ôn từ vựng");
  });

  it("không gửi trùng khi cron chạy lại trong cửa sổ", async () => {
    const world = createWorld();
    await task("Việc A", { dueDate: "2026-12-01" });

    await world.tick("2026-12-01", "08:00");
    await world.tick("2026-12-01", "08:00");
    await world.tick("2026-12-01", "08:05");
    await world.tick("2026-12-01", "08:55");

    expect(world.rest.sent(CHECKIN)).toHaveLength(1);
    expect(world.ai.requests).toHaveLength(1);
  });

  it("không gửi trùng khi hai lượt cron chạy chồng nhau", async () => {
    const world = createWorld();
    world.at("2026-12-01", "08:00");
    await Promise.all([
      runScheduled(world.env, world.deps),
      runScheduled(world.env, world.deps),
    ]);
    expect(world.rest.sent(CHECKIN)).toHaveLength(1);
    expect(world.rest.sent(TASKS)).toHaveLength(1);
  });

  it("đưa đúng 3 gợi ý theo thứ tự của hàm xếp hạng cho AI", async () => {
    const world = createWorld();
    const tasks = [
      await task("Việc không hạn", { complexity: 1, estimateMinutes: 15 }),
      await task("Việc hạn xa", { dueDate: "2026-12-20", complexity: 2, estimateMinutes: 60 }),
      await task("Việc khó hạn mai", { dueDate: "2026-12-02", complexity: 3, estimateMinutes: 180 }),
      await task("Việc quá hạn", { dueDate: "2026-11-28", complexity: 1, estimateMinutes: 20 }),
    ];
    const expected = topSuggestions(tasks, helsinki("2026-12-01", "08:00"), 3).map(
      (item) => item.task.title,
    );
    // Thứ tự xếp hạng phải khác thứ tự tạo, nếu không test chẳng chứng minh gì.
    expect(expected).not.toEqual(tasks.slice(0, 3).map((t) => t.title));

    await world.tick("2026-12-01", "08:00");

    const prompt = promptText(world.ai.requests[0]!);
    const block = prompt.slice(prompt.indexOf("Gợi ý việc hôm nay"));
    const listed = [...block.matchAll(/^\d\. (.+?) \(/gm)].map((match) => match[1]);
    expect(listed).toEqual(expected);
    expect(block).toContain("giữ đúng thứ tự");
  });

  it("vẫn giữ thứ tự gợi ý khi Claude lỗi", async () => {
    const world = createWorld();
    const tasks = [
      await task("Việc một"),
      await task("Việc hai", { dueDate: "2026-12-02", complexity: 3, estimateMinutes: 90 }),
    ];
    world.replies.push(...Array.from({ length: 3 }, () => () => errorReply(500)));

    await world.tick("2026-12-01", "08:00");

    const expected = topSuggestions(tasks, helsinki("2026-12-01", "08:00"), 3);
    const message = world.rest.sent(CHECKIN)[0]!;
    expect(message).toContain(`1. ${expected[0]!.task.title}`);
    expect(message).toContain(`2. ${expected[1]!.task.title}`);
  });

  it("gửi lỗi thì chưa bật cờ, lượt sau gửi lại", async () => {
    const world = createWorld();
    const due = await task("Việc A", { dueDate: "2026-12-01" });
    world.rest.fail("send", CHECKIN);

    await world.tick("2026-12-01", "08:00");
    expect(world.rest.sent(CHECKIN)).toEqual([]);
    expect(await getTask(env.DB, due.id)).toMatchObject({ dueMorningReminded: false });

    await world.tick("2026-12-01", "08:05");
    expect(world.rest.sent(CHECKIN)).toHaveLength(1);
    expect(await getTask(env.DB, due.id)).toMatchObject({ dueMorningReminded: true });
  });

  it("tách nhiều tin: lỗi giữa chừng thì chỉ gửi phần còn thiếu, không chào lại", async () => {
    const world = createWorld();
    const ids: number[] = [];
    for (let i = 0; i < 25; i++) {
      ids.push((await task(`Việc ${i} ${"dài ".repeat(30)}`, { dueDate: "2026-12-01" })).id);
    }
    world.rest.fail("send", CHECKIN, 1);

    await world.tick("2026-12-01", "08:00");
    const first = world.rest.sent(CHECKIN);
    expect(first).toHaveLength(1);
    const flagged = async () =>
      (await Promise.all(ids.map((id) => getTask(env.DB, id)))).filter(
        (t) => t!.dueMorningReminded,
      ).length;
    expect(await flagged()).toBeLessThan(ids.length);

    await world.tick("2026-12-01", "08:05");
    expect(await flagged()).toBe(ids.length);
    expect(world.ai.requests).toHaveLength(1);
    const all = world.rest.sent(CHECKIN);
    expect(all.every((message) => message.length <= 2000)).toBe(true);
    expect(all.filter((message) => message.includes(AI_TEXT))).toHaveLength(1);
    // Mỗi việc xuất hiện đúng một lần trong mọi tin đã gửi.
    const listed = all.join("\n").match(/^• #\d+ /gm)!;
    expect(listed).toHaveLength(ids.length);
    expect(new Set(listed).size).toBe(ids.length);
  });
});

describe("check-in tối", () => {
  it("kèm streak ngắn, nhắc hạn ngày mai và việc quá hạn đúng một lần", async () => {
    const world = createWorld();
    for (const date of ["2026-11-30", "2026-12-01"]) {
      await addCheckin(env.DB, {
        localDate: date,
        kind: "evening",
        content: "ổn",
        authorId: COACHEE,
      });
    }
    const tomorrow = await task("Chuẩn bị thuyết trình", { dueDate: "2026-12-02" });
    const overdue = await task("Trả sách", { dueDate: "2026-11-27" });

    await world.tick("2026-12-01", "21:00");

    const message = world.rest.sent(CHECKIN)[0]!;
    expect(message.startsWith(`${AI_TEXT}\n\n🔥 Chuỗi: 2 ngày.\n\n🌙`)).toBe(true);
    expect(message).toContain(`• #${tomorrow.id} Chuẩn bị thuyết trình`);
    expect(message).toContain(`• #${overdue.id} Trả sách`);
    expect(await getTask(env.DB, tomorrow.id)).toMatchObject({ dueEveReminded: true });
    expect(await getTask(env.DB, overdue.id)).toMatchObject({ overdueNudged: true });

    // Tối hôm sau: việc quá hạn đã nhắc thì thôi.
    await world.tick("2026-12-02", "21:00");
    const next = world.rest.sent(CHECKIN)[1]!;
    expect(next).not.toContain("Trả sách");
    expect(next).not.toContain("Chuẩn bị thuyết trình");
  });

  it("gateway lỗi không chặn check-in", async () => {
    const world = createWorld();
    world.env.GATEWAY = {
      getByName: () => ({ fetch: async () => Promise.reject(new Error("DO lỗi")) }),
    } as unknown as typeof world.env.GATEWAY;

    await world.tick("2026-12-01", "21:00");

    expect(world.rest.sent(CHECKIN)).toHaveLength(1);
  });
});

describe("nhắc giờ riêng", () => {
  it("gửi đúng một lần bằng mẫu câu, không gọi AI", async () => {
    const world = createWorld();
    const due = await task("Gọi điện", { remindAt: helsinki("2026-12-01", "15:00") });

    await world.tick("2026-12-01", "14:55");
    expect(world.rest.calls).toEqual([]);

    await world.tick("2026-12-01", "15:00");
    await world.tick("2026-12-01", "15:05");

    expect(world.rest.sent(CHECKIN)).toHaveLength(1);
    expect(world.rest.sent(CHECKIN)[0]).toMatch(new RegExp(`^⏰[^\\n]+\\n• #${due.id} Gọi điện`));
    expect(world.rest.calls).toHaveLength(1);
    expect(world.ai.requests).toEqual([]);
    expect((await getTask(env.DB, due.id))!.remindSentAt).not.toBeNull();
  });

  it("gửi lỗi thì lượt sau gửi lại", async () => {
    const world = createWorld();
    const due = await task("Uống thuốc", { remindAt: helsinki("2026-12-01", "15:00") });
    world.rest.fail("send", CHECKIN);

    await world.tick("2026-12-01", "15:00");
    expect((await getTask(env.DB, due.id))!.remindSentAt).toBeNull();

    await world.tick("2026-12-01", "15:05");
    expect(world.rest.sent(CHECKIN)).toHaveLength(1);
    expect((await getTask(env.DB, due.id))!.remindSentAt).not.toBeNull();
  });

  it("hai lượt chồng nhau không nhắc trùng", async () => {
    const world = createWorld();
    await task("Gọi điện", { remindAt: helsinki("2026-12-01", "15:00") });
    world.at("2026-12-01", "15:00");
    await Promise.all([
      runScheduled(world.env, world.deps),
      runScheduled(world.env, world.deps),
    ]);
    expect(world.rest.sent(CHECKIN)).toHaveLength(1);
  });
});

describe("lượt cron không có gì để làm", () => {
  it("không gọi AI, không gọi Discord; chỉ gọi /ensure một lần", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    // Dùng REST và client AI THẬT: mọi lời gọi mạng đều đi qua fetch toàn cục.
    const { env: realDeps, gatewayCalls } = testEnv();
    await task("Việc chưa đến hạn nhắc", {
      dueDate: "2026-12-01",
      remindAt: helsinki("2026-12-01", "18:00"),
    });
    const now = helsinki("2026-12-01", "14:00");
    await setSetting(env.DB, BOARD_MESSAGE_KEY, "1");
    await setSetting(env.DB, BOARD_CONTENT_KEY, renderBoard(await listOpenTasks(env.DB), now));

    await runScheduled(realDeps, { now: () => now });

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(gatewayCalls).toEqual(["gateway https://gateway/ensure"]);
  });

  it("trên database trống cũng không gọi gì", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const { env: realDeps } = testEnv();
    await runScheduled(realDeps, { now: () => helsinki("2026-12-01", "03:00") });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("sang ngày mới thì sửa bảng việc đã có, không tạo bảng mới", async () => {
    const world = createWorld();
    await task("Việc A", { dueDate: "2026-12-02" });
    await world.tick("2026-12-01", "21:00");
    const boardCalls = () => world.rest.calls.filter((c) => c.channelId === TASKS);
    expect(boardCalls().map((c) => c.method)).toEqual(["send", "pin"]);

    await world.tick("2026-12-01", "23:55");
    expect(boardCalls()).toHaveLength(2);

    await world.tick("2026-12-02", "00:00");
    expect(boardCalls().map((c) => c.method)).toEqual(["send", "pin", "edit"]);
    expect(boardCalls()[2]!.content).toContain("📌 **Hôm nay**");
    expect(world.ai.requests).toHaveLength(1);
  });
});
