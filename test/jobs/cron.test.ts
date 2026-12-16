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
import { renderBoard } from "../../src/logic";
import { helsinki } from "../logic/helpers";
import { CHECKIN, COACHEE, TASKS, createWorld, testEnv } from "./harness";

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
});

const task = (title: string, fields: Omit<NewTask, "title"> = {}) =>
  createTask(env.DB, { ...fields, title });

describe("chốt việc 09:00", () => {
  it("gửi mẫu chốt việc kèm nhắc hạn, bật cờ và cập nhật bảng việc ghim", async () => {
    const world = createWorld();
    const today = await task("Nộp bài luận", { dueDate: "2026-12-01" });
    const later = await task("Đọc sách", { dueDate: "2026-12-10" });

    await world.tick("2026-12-01", "09:00");

    const [message, ...others] = world.rest.sent(CHECKIN);
    expect(others).toEqual([]);
    expect(message!.startsWith("09:00. Chốt việc hôm nay:")).toBe(true);
    expect(message).toContain("Vẽ");
    expect(message).toContain("Học tiếng Phần");
    expect(message).not.toContain("Bài trên trường công");
    expect(message).toContain(`• #${today.id} Nộp bài luận`);
    expect(message).not.toContain("Đọc sách");
    expect(await getTask(env.DB, today.id)).toMatchObject({ dueMorningReminded: true });
    expect(await getTask(env.DB, later.id)).toMatchObject({ dueMorningReminded: false });
    expect(world.ai.requests).toEqual([]);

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

    await world.tick(date, "09:00");

    expect(world.rest.sent(CHECKIN)).toHaveLength(1);
    expect(world.rest.sent(CHECKIN)[0]).toContain(`• #${due.id} Ôn từ vựng`);
    expect(await getTask(env.DB, due.id)).toMatchObject({ dueMorningReminded: true });
    expect(world.ai.requests).toEqual([]);
  });

  it("không gửi trùng khi cron chạy lại trong cửa sổ", async () => {
    const world = createWorld();
    await task("Việc A", { dueDate: "2026-12-01" });

    await world.tick("2026-12-01", "09:00");
    await world.tick("2026-12-01", "09:00");
    await world.tick("2026-12-01", "09:05");
    await world.tick("2026-12-01", "09:55");

    expect(world.rest.sent(CHECKIN)).toHaveLength(1);
    expect(world.ai.requests).toHaveLength(0);
    const titles = (await listOpenTasks(env.DB)).map((item) => item.title);
    expect(titles.filter((title) => title === "Vẽ")).toHaveLength(1);
    expect(titles.filter((title) => title === "Học tiếng Phần")).toHaveLength(1);
  });

  it("không gửi trùng khi hai lượt cron chạy chồng nhau", async () => {
    const world = createWorld();
    world.at("2026-12-01", "09:00");
    await Promise.all([
      runScheduled(world.env, world.deps),
      runScheduled(world.env, world.deps),
    ]);
    expect(world.rest.sent(CHECKIN)).toHaveLength(1);
    expect(world.rest.sent(TASKS)).toHaveLength(1);
  });

  it("thêm bài trường công từ 2027-01-06 và không tạo trước ngày đó", async () => {
    const before = createWorld();
    await before.tick("2027-01-05", "09:00");
    const titled = async (date: string) =>
      (await listOpenTasks(env.DB))
        .filter((item) => item.dueDate === date)
        .map((item) => item.title);
    expect(await titled("2027-01-05")).toEqual(expect.arrayContaining(["Vẽ", "Học tiếng Phần"]));
    expect(await titled("2027-01-05")).not.toContain("Bài trên trường công");

    const world = createWorld();
    await world.tick("2027-01-06", "09:00");
    await world.tick("2027-01-06", "09:05");
    const titles = await titled("2027-01-06");
    expect(titles.filter((title) => title === "Bài trên trường công")).toHaveLength(1);
    expect(titles.filter((title) => title === "Vẽ")).toHaveLength(1);
    expect(world.rest.sent(CHECKIN)).toHaveLength(1);
    expect(world.rest.sent(CHECKIN)[0]).toContain("Bài trên trường công");
    expect(world.ai.requests).toEqual([]);
  });

  it("gửi lỗi thì chưa bật cờ, lượt sau gửi lại", async () => {
    const world = createWorld();
    const due = await task("Việc A", { dueDate: "2026-12-01" });
    world.rest.fail("send", CHECKIN);

    await world.tick("2026-12-01", "09:00");
    expect(world.rest.sent(CHECKIN)).toEqual([]);
    expect(await getTask(env.DB, due.id)).toMatchObject({ dueMorningReminded: false });

    await world.tick("2026-12-01", "09:05");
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

    await world.tick("2026-12-01", "09:00");
    const first = world.rest.sent(CHECKIN);
    expect(first).toHaveLength(1);
    const flagged = async () =>
      (await Promise.all(ids.map((id) => getTask(env.DB, id)))).filter(
        (t) => t!.dueMorningReminded,
      ).length;
    expect(await flagged()).toBeLessThan(ids.length);

    await world.tick("2026-12-01", "09:05");
    expect(await flagged()).toBe(ids.length);
    expect(world.ai.requests).toHaveLength(0);
    const all = world.rest.sent(CHECKIN);
    expect(all.every((message) => message.length <= 2000)).toBe(true);
    expect(all.filter((message) => message.includes("Chốt việc hôm nay"))).toHaveLength(1);
    const listed = all.join("\n").match(/^• #\d+ /gm)!;
    expect(new Set(listed).size).toBe(listed.length);
    expect(listed).toHaveLength(ids.length + 2);
    for (const id of ids) expect(all.join("\n")).toContain(`• #${id} `);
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
    expect(message).toContain("21:00. Làm được gì, tới đâu rồi?");
    expect(message).toContain("Chuỗi: 2 ngày.");
    expect(world.ai.requests).toEqual([]);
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

    const sent = world.rest.sent(CHECKIN);
    expect(sent).toHaveLength(2);
    expect(sent.some((message) => message.includes(`• #${due.id} Gọi điện`))).toBe(true);
    expect(sent.some((message) => message.startsWith("15:00. Làm được gì"))).toBe(true);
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
    const sent = world.rest.sent(CHECKIN);
    expect(sent.some((message) => message.includes(`• #${due.id} Uống thuốc`))).toBe(true);
    expect(sent.some((message) => message.startsWith("15:00. Làm được gì"))).toBe(true);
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
    expect(world.rest.sent(CHECKIN)).toHaveLength(2);
  });

  it("giữ giờ nhắc trong giờ nghỉ trưa và gửi lúc 14:00, không gửi câu 12:00 muộn", async () => {
    const world = createWorld();
    const noon = await task("Ăn trưa", { remindAt: helsinki("2026-12-01", "12:30") });
    const early = await task("Gọi lại", { remindAt: helsinki("2026-12-01", "12:00") });

    await world.tick("2026-12-01", "12:00");
    expect(world.rest.sent(CHECKIN)).toHaveLength(1);
    expect(world.rest.sent(CHECKIN)[0]).toContain("12:00. Làm được gì");
    expect((await getTask(env.DB, noon.id))!.remindSentAt).toBeNull();
    expect((await getTask(env.DB, early.id))!.remindSentAt).toBeNull();

    await world.tick("2026-12-01", "12:30");
    await world.tick("2026-12-01", "13:55");
    expect(world.rest.sent(CHECKIN)).toHaveLength(1);

    await world.tick("2026-12-01", "14:00");
    const sent = world.rest.sent(CHECKIN);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toContain(`• #${noon.id} Ăn trưa`);
    expect(sent[1]).toContain(`• #${early.id} Gọi lại`);
    expect(world.ai.requests).toEqual([]);
    const standing = (await listOpenTasks(env.DB)).filter((item) => item.dueDate === "2026-12-01");
    expect(standing.map((item) => item.title)).toEqual(
      expect.arrayContaining(["Vẽ", "Học tiếng Phần"]),
    );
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
    expect(boardCalls()[2]!.content).toContain("**Hôm nay**");
    expect(world.ai.requests).toHaveLength(0);
  });
});
