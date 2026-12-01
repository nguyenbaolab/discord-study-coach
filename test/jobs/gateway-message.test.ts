// Handler tin nhắn với Claude và Discord REST giả.
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createTask,
  getRecentMessages,
  getSetting,
  listCheckins,
  listOpenTasks,
} from "../../src/db";
import { CHAT_ERROR_REPLY } from "../../src/ai";
import { checkinKind } from "../../src/handlers/gateway-message";
import { BOARD_MESSAGE_KEY } from "../../src/jobs/board";
import { suggestRanker } from "../../src/jobs/ranking";
import { rankNextTasks } from "../../src/logic";
import { errorReply, textReply, toolReply } from "../ai/fake";
import { helsinki, makeTask } from "../logic/helpers";
import {
  AI_TEXT,
  CHAT,
  CHECKIN,
  COACHEE,
  OWNER,
  TASKS,
  WEEKLY,
  createWorld,
  promptText,
} from "./harness";

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
});

const messages = () => getRecentMessages(env.DB, { limit: 50 });
const checkins = () => listCheckins(env.DB, "2026-01-01", "2027-01-01");

describe("handleGatewayMessage", () => {
  it.each([
    ["#trò-chuyện", CHAT],
    ["#việc", TASKS],
    ["#check-in", CHECKIN],
  ])("trả lời trong %s và lưu cả hai tin", async (_name, channel) => {
    const world = createWorld();
    await world.say(channel, "Chào bạn");

    expect(world.rest.calls).toMatchObject([
      { method: "send", channelId: channel, content: AI_TEXT },
    ]);
    expect(await messages()).toMatchObject([
      { content: "Chào bạn", isBot: false, authorId: COACHEE, channelId: channel },
      { content: AI_TEXT, isBot: true, channelId: channel },
    ]);
  });

  it("đưa ngữ cảnh vào, không lặp lại tin đang trả lời", async () => {
    await createTask(env.DB, { title: "Làm bài tập xác suất" });
    const world = createWorld();
    await world.say(CHAT, "tin thứ nhất");
    world.at("2026-12-01", "12:01");
    await world.say(CHAT, "tin thứ hai đặc biệt");

    const prompt = promptText(world.ai.requests.at(-1)!);
    expect(prompt).toContain("Làm bài tập xác suất");
    expect(prompt).toContain("Người học: tin thứ nhất");
    expect(prompt).toContain(`Bot: ${AI_TEXT}`);
    expect(prompt.split("tin thứ hai đặc biệt")).toHaveLength(2);
    expect(prompt).toContain("kênh #trò-chuyện, người gửi: cô ấy");
  });

  it("idempotent theo id: gửi lại sự kiện thì không làm gì", async () => {
    const world = createWorld();
    await world.say(CHECKIN, "Hôm nay ổn", { id: "500" });
    await world.say(CHECKIN, "Hôm nay ổn", { id: "500" });

    expect(world.ai.requests).toHaveLength(1);
    expect(world.rest.calls).toHaveLength(1);
    expect(await checkins()).toHaveLength(1);
  });

  it("bỏ qua hoàn toàn tin của bot", async () => {
    const world = createWorld();
    await world.say(CHAT, "bíp", { author: { id: "999", username: "bot", bot: true } });

    expect(await messages()).toEqual([]);
    expect(world.ai.requests).toEqual([]);
    expect(world.rest.calls).toEqual([]);
  });

  it.each([
    ["kênh khác", "77", {}],
    ["tin chỉ có ảnh", CHAT, { content: "" }],
    ["tin hệ thống đã ghim", TASKS, { type: 6 }],
    ["#tóm-tắt-tuần khi không có câu hỏi", WEEKLY, {}],
  ])("chỉ lưu, không trả lời: %s", async (_name, channel, fields) => {
    const world = createWorld();
    await world.say(channel, "nội dung", fields);

    expect(await messages()).toHaveLength(1);
    expect(world.ai.requests).toEqual([]);
    expect(world.rest.calls).toEqual([]);
    expect(await checkins()).toEqual([]);
  });

  it("trả lời tin dạng reply", async () => {
    const world = createWorld();
    await world.say(CHAT, "ừ được", { type: 19 });
    expect(world.rest.calls).toHaveLength(1);
  });

  it("ghi check-in của cô ấy với loại theo giờ và ngày local", async () => {
    const world = createWorld();
    for (const [date, time] of [
      ["2026-12-01", "08:10"],
      ["2026-12-01", "14:00"],
      ["2026-12-01", "21:15"],
      ["2026-12-02", "00:30"],
    ] as const) {
      world.at(date, time);
      await world.say(CHECKIN, `lúc ${time}`);
    }

    expect((await checkins()).map((c) => [c.localDate, c.kind, c.content])).toEqual([
      ["2026-12-01", "morning", "lúc 08:10"],
      ["2026-12-01", "free", "lúc 14:00"],
      ["2026-12-01", "evening", "lúc 21:15"],
      ["2026-12-02", "free", "lúc 00:30"],
    ]);
  });

  it("không ghi check-in cho người khác hoặc ở kênh khác", async () => {
    const world = createWorld();
    await world.say(CHECKIN, "cố lên nhé", { from: OWNER });
    await world.say(CHAT, "hôm nay vui");

    expect(await checkins()).toEqual([]);
    expect(promptText(world.ai.requests[0]!)).toContain("người gửi: người dùng (không phải cô ấy)");
  });

  it("việc thay đổi qua tool thì tạo bảng ghim, lần sau sửa đúng tin đó", async () => {
    const world = createWorld();
    const add = (title: string) => () =>
      toolReply(["add_task", { title, estimate_minutes: 30, complexity: 1 }]);
    world.replies.push(add("Đọc chương 1"), () => textReply("Đã ghi"));
    await world.say(CHAT, "thêm việc đọc chương 1");

    expect(await listOpenTasks(env.DB)).toMatchObject([{ title: "Đọc chương 1" }]);
    expect(world.rest.sent(CHAT)).toEqual(["Đã ghi"]);
    expect(world.rest.calls.filter((c) => c.channelId === TASKS).map((c) => c.method)).toEqual([
      "send",
      "pin",
    ]);
    const boardId = (await getSetting(env.DB, BOARD_MESSAGE_KEY))!;

    world.replies.push(add("Đọc chương 2"), () => textReply("Đã ghi"));
    await world.say(CHAT, "thêm chương 2");
    const last = world.rest.calls.at(-1)!;
    expect(last).toMatchObject({ method: "edit", channelId: TASKS, messageId: boardId });
    expect(last.content).toContain("Đọc chương 2");

    // Ai đó xoá tin bảng: lần đổi kế tiếp tạo bảng mới và ghim lại.
    world.rest.messages.delete(boardId);
    world.replies.push(add("Đọc chương 3"), () => textReply("Đã ghi"));
    await world.say(CHAT, "thêm chương 3");
    expect(await getSetting(env.DB, BOARD_MESSAGE_KEY)).not.toBe(boardId);
    expect(world.rest.calls.slice(-2).map((c) => c.method)).toEqual(["send", "pin"]);
  });

  it("ghim lỗi (thiếu quyền) không làm hỏng bảng, lần sau thử ghim lại", async () => {
    const world = createWorld();
    world.rest.fail("pin", TASKS);
    const add = () => toolReply(["add_task", { title: "A", estimate_minutes: 5, complexity: 1 }]);
    world.replies.push(add, () => textReply("Đã ghi"));
    await world.say(CHAT, "thêm A");
    expect(await getSetting(env.DB, BOARD_MESSAGE_KEY)).not.toBeNull();

    world.replies.push(add, () => textReply("Đã ghi"));
    await world.say(CHAT, "thêm nữa");
    expect(world.rest.calls.slice(-2).map((c) => c.method)).toEqual(["edit", "pin"]);
  });

  it("vẫn cập nhật bảng khi gửi câu trả lời lỗi", async () => {
    const world = createWorld();
    world.rest.fail("send", CHAT);
    world.replies.push(
      () => toolReply(["add_task", { title: "A", estimate_minutes: 5, complexity: 1 }]),
      () => textReply("Đã ghi"),
    );

    await expect(world.say(CHAT, "thêm A")).rejects.toThrow();
    expect(world.rest.sent(TASKS)).toHaveLength(1);
  });

  it("có tool suggest_next, trả việc theo thứ tự của hàm xếp hạng", async () => {
    const quick = await createTask(env.DB, { title: "Việc nhỏ", estimateMinutes: 10 });
    const urgent = await createTask(env.DB, {
      title: "Việc gấp",
      dueDate: "2026-12-01",
      estimateMinutes: 120,
      complexity: 3,
    });
    const world = createWorld();
    world.replies.push(
      () => toolReply(["suggest_next", {}]),
      () => textReply("Làm việc gấp trước nhé"),
    );
    await world.say(CHAT, "làm gì tiếp?");

    expect(world.ai.requests[0]!.tools!.map((t) => t.name)).toContain("suggest_next");
    const result = JSON.stringify(world.ai.requests[1]!.messages.at(-1)!.content);
    const order = rankNextTasks([quick, urgent], helsinki("2026-12-01", "12:00")).map(
      (item) => item.task.title,
    );
    expect(order).toEqual(["Việc gấp", "Việc nhỏ"]);
    expect(result.indexOf(order[0]!)).toBeLessThan(result.indexOf(order[1]!));
  });

  it("Claude lỗi thì trả lời dự phòng", async () => {
    const world = createWorld();
    world.replies.push(...Array.from({ length: 3 }, () => () => errorReply(500)));
    await world.say(CHAT, "alo");
    expect(world.rest.sent(CHAT)).toEqual([CHAT_ERROR_REPLY]);
  });
});

describe("checkinKind", () => {
  it.each([
    ["04:59", "free"],
    ["05:00", "morning"],
    ["11:59", "morning"],
    ["12:00", "free"],
    ["17:59", "free"],
    ["18:00", "evening"],
    ["23:59", "evening"],
  ])("%s -> %s", (time, kind) => {
    expect(checkinKind(helsinki("2026-07-01", time), "Europe/Helsinki")).toBe(kind);
  });
});

describe("suggestRanker", () => {
  const tasks = [
    makeTask(1, { dueDate: "2026-12-01", estimateMinutes: 120 }),
    makeTask(2, { estimateMinutes: 15 }),
    makeTask(3, { dueDate: "2026-12-03", estimateMinutes: 20 }),
  ];
  const rank = async (availableMinutes: number | null) =>
    (
      await suggestRanker(tasks, {
        now: helsinki("2026-12-01", "09:00"),
        timeZone: "Europe/Helsinki",
        availableMinutes,
      })
    ).map((task) => task.id);

  it("giữ nguyên thứ tự xếp hạng", async () => {
    expect(await rank(null)).toEqual([1, 3, 2]);
  });

  it("chỉ giữ việc vừa thời gian rảnh; không có việc nào vừa thì trả tất cả", async () => {
    expect(await rank(30)).toEqual([3, 2]);
    expect(await rank(5)).toEqual([1, 3, 2]);
  });
});
