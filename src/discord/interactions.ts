// Slash command qua Discord HTTP Interactions. Chỉ đọc/ghi D1, không gọi AI hay mạng ngoài,
// nên trả lời kịp 3 giây và vẫn chạy khi gateway rớt.
import {
  completeTask,
  createTask,
  findTasks,
  getTask,
  listActivityDates,
  listOpenTasks,
  type Task,
  type TaskComplexity,
} from "../db";
import type { Env } from "../env";
import { performReset } from "../jobs/reset";
import { isLunchQuiet } from "../logic/schedule";
import { computeStreak } from "../logic/streak";
import { toLocalDate } from "../time";
import { TITLE_MAX_LENGTH } from "./commands";
import { formatDate, formatRemindAt, formatTaskLine } from "./format";
import { addDays, localToUtc, parseDue, parseEstimate, parseTime } from "./parse";
import { MESSAGE_LIMIT, truncate } from "./text";
import { SIGNATURE_HEADER, TIMESTAMP_HEADER, verifyDiscordSignature } from "./verify";

/** Xếp việc chưa xong theo thứ tự nên làm; phần tử đầu là nên làm trước. */
export type RankNextTasks = (tasks: Task[], now: Date) => ReadonlyArray<Task | { task: Task }>;

export interface InteractionDeps {
  /** Không truyền thì /task next dùng thứ tự theo hạn. */
  rankNextTasks?: RankNextTasks;
  /** Gọi (qua ctx.waitUntil) sau khi thêm hoặc xong việc. */
  onTasksChanged?: (env: Env) => unknown;
  /** Đồng hồ, để test. */
  now?: () => Date;
}

const InteractionType = { PING: 1, COMMAND: 2, AUTOCOMPLETE: 4 } as const;
const ResponseType = { PONG: 1, MESSAGE: 4, AUTOCOMPLETE: 8 } as const;
const EPHEMERAL = 64;
const MAX_CHOICES = 25;
const CHOICE_NAME_LIMIT = 100;
const NEXT_COUNT = 3;
/** Điểm findTasks từ mức này mới đủ chắc để đánh dấu xong. */
const CONFIDENT_SCORE = 60;

interface OptionValue {
  name: string;
  value?: unknown;
  focused?: boolean;
  options?: OptionValue[];
}

interface Interaction {
  type: number;
  data?: { name?: string; options?: OptionValue[] };
}

interface Context {
  env: Env;
  ctx: ExecutionContext;
  deps: InteractionDeps;
  now: Date;
  today: string;
}

/** Câu trả lời công khai trong kênh. Tiêu đề việc do người dùng gõ nên tắt mọi mention. */
function reply(content: string, flags?: number): Response {
  return Response.json({
    type: ResponseType.MESSAGE,
    data: { content: truncate(content), allowed_mentions: { parse: [] }, flags },
  });
}

/** Chỉ người gõ lệnh thấy; dùng cho lỗi nhập liệu. */
function whisper(content: string): Response {
  return reply(content, EPHEMERAL);
}

function choices(list: { name: string; value: string }[]): Response {
  return Response.json({ type: ResponseType.AUTOCOMPLETE, data: { choices: list } });
}

function stringOption(options: OptionValue[], name: string): string | null {
  const value = options.find((option) => option.name === name)?.value;
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}

function notifyTasksChanged({ env, ctx, deps }: Context): void {
  const callback = deps.onTasksChanged;
  if (!callback) return;
  ctx.waitUntil(
    (async () => {
      try {
        await callback(env);
      } catch (error) {
        console.error("onTasksChanged failed", error);
      }
    })(),
  );
}

async function addTask(context: Context, options: OptionValue[]): Promise<Response> {
  const { env, now, today } = context;
  const title = stringOption(options, "title")?.replace(/\s+/g, " ");
  if (!title) return whisper("Thiếu tên việc.");
  if (title.length > TITLE_MAX_LENGTH) {
    return whisper(`Tên việc hơi dài. Rút còn ${TITLE_MAX_LENGTH} ký tự.`);
  }

  let dueDate: string | null = null;
  const dueText = stringOption(options, "due");
  if (dueText) {
    dueDate = parseDue(dueText, today);
    if (!dueDate) {
      return whisper(
        `Chưa hiểu hạn “${truncate(dueText, 50)}”. Dùng YYYY-MM-DD, “hôm nay”, “mai”, “thứ 6” hoặc “chủ nhật”.`,
      );
    }
    if (dueDate < today) {
      return whisper(`Ngày ${formatDate(dueDate, today)} đã qua. Chọn ngày khác.`);
    }
  }

  let remindAt: Date | null = null;
  const remindText = stringOption(options, "remind");
  if (remindText) {
    const time = parseTime(remindText);
    if (!time) {
      return whisper(
        `Chưa hiểu giờ “${truncate(remindText, 50)}”. Dùng HH:MM, ví dụ 15:00.`,
      );
    }
    remindAt = localToUtc(dueDate ?? today, time, env.TIMEZONE);
    if (remindAt <= now) {
      if (dueDate) {
        return whisper("Giờ nhắc đó hôm nay đã qua. Chọn giờ muộn hơn hoặc bỏ phần nhắc.");
      }
      remindAt = localToUtc(addDays(today, 1), time, env.TIMEZONE);
    }
  }

  let estimateMinutes: number | null = null;
  const estimateText = stringOption(options, "estimate");
  if (estimateText) {
    estimateMinutes = parseEstimate(estimateText);
    if (estimateMinutes === null) {
      return whisper(
        `Chưa hiểu thời gian “${truncate(estimateText, 50)}”. Dùng “45”, “30p”, “2h” hoặc “1h30”.`,
      );
    }
  }

  const complexity = options.find((option) => option.name === "complexity")?.value ?? null;
  if (complexity !== null && complexity !== 1 && complexity !== 2 && complexity !== 3) {
    return whisper("Độ khó chỉ từ 1 đến 3.");
  }

  const task = await createTask(
    env.DB,
    {
      title,
      dueDate,
      remindAt,
      estimateMinutes,
      complexity: complexity as TaskComplexity | null,
    },
    now,
  );
  notifyTasksChanged(context);
  const moved =
    remindAt && isLunchQuiet(remindAt, env.TIMEZONE)
      ? "\nGiờ này nằm trong 12:00–14:00. Nhắc sẽ gửi lúc 14:00."
      : "";
  return reply(`Đã ghi:\n${formatTaskLine(task, today, env.TIMEZONE)}${moved}`);
}

async function finishTask(context: Context, task: Task): Promise<Response> {
  const { env, now, today } = context;
  const done = await completeTask(env.DB, task.id, { doneDate: today, now });
  if (!done) return alreadyDone(task);
  notifyTasksChanged(context);
  let content = `Xong: \`#${done.id}\` ${done.title}.`;
  if (done.remindAt && !done.remindSentAt && new Date(done.remindAt) > now) {
    content += `\nĐã bỏ nhắc ${formatRemindAt(done.remindAt, today, env.TIMEZONE)}.`;
  }
  return reply(content);
}

function alreadyDone(task: Task): Response {
  return whisper(`Việc \`#${task.id}\` ${task.title} đã xong từ trước.`);
}

async function doneTask(context: Context, options: OptionValue[]): Promise<Response> {
  const { env, today } = context;
  const query = stringOption(options, "task");
  if (!query) return whisper("Chọn việc đã xong.");

  // Xét id trước: nếu để findTasks lo, id của việc đã xong sẽ bị đem tìm như một phần tiêu đề.
  const idMatch = /^#?(\d+)$/.exec(query);
  if (idMatch) {
    const task = await getTask(env.DB, Number(idMatch[1]));
    if (task?.status === "reset") {
      return whisper(`Việc \`#${task.id}\` ${task.title} đã bị xoá sổ khi reset.`);
    }
    if (task) return task.status === "done" ? alreadyDone(task) : finishTask(context, task);
  }

  const matches = await findTasks(env.DB, query, { preferDueDate: today });
  const best = matches[0];
  if (!best) {
    return whisper(
      `Không thấy việc chưa xong khớp “${truncate(query, 100)}”. Xem /task list.`,
    );
  }
  const todayTied = matches.filter(
    (match) => match.score === best.score && match.task.dueDate === today,
  );
  const todayWins = best.score >= 90 && todayTied.length === 1;
  if ((best.score >= CONFIDENT_SCORE && best.score > (matches[1]?.score ?? 0)) || todayWins) {
    return finishTask(context, todayWins ? todayTied[0]!.task : best.task);
  }
  const lines = matches.map((match) => formatTaskLine(match.task, today, env.TIMEZONE));
  return whisper(
    `Chưa chắc việc nào. Chọn trong gợi ý hoặc gõ số của việc:\n${lines.join("\n")}`,
  );
}

/** Ghép tiêu đề và các dòng, chừa chỗ cho câu "còn N việc nữa" khi quá dài. */
function joinWithinLimit(header: string, lines: string[]): string {
  const shown = [header];
  let length = header.length;
  for (const [index, line] of lines.entries()) {
    if (length + line.length + 1 > MESSAGE_LIMIT - 40) {
      shown.push(`…và ${lines.length - index} việc nữa.`);
      break;
    }
    shown.push(line);
    length += line.length + 1;
  }
  return shown.join("\n");
}

const NOTHING_OPEN = "Không còn việc đang chờ.";

async function listTasks({ env, today }: Context): Promise<Response> {
  const tasks = await listOpenTasks(env.DB);
  if (tasks.length === 0) return reply(NOTHING_OPEN);
  const lines = tasks.map((task) => formatTaskLine(task, today, env.TIMEZONE));
  return reply(joinWithinLimit(`Việc đang chờ (${tasks.length}):`, lines));
}

async function nextTasks({ env, deps, now, today }: Context): Promise<Response> {
  const tasks = await listOpenTasks(env.DB);
  if (tasks.length === 0) return reply(NOTHING_OPEN);
  const ranked = deps.rankNextTasks ? deps.rankNextTasks(tasks, now) : tasks;
  const top = ranked.slice(0, NEXT_COUNT).map((item) => ("task" in item ? item.task : item));
  if (top.length === 0) {
    return reply("Chưa có gợi ý. Xem /task list.");
  }
  const lines = top.map(
    (task, index) => `${index + 1}. ${formatTaskLine(task, today, env.TIMEZONE)}`,
  );
  return reply(`Làm tiếp, theo thứ tự:\n${lines.join("\n")}\nBắt đầu từ việc 1.`);
}

async function showStreak({ env, now, today }: Context): Promise<Response> {
  const dates = await listActivityDates(env.DB, env.COACHEE_USER_ID, { to: today });
  const { current, activeToday } = computeStreak(dates, now, env.TIMEZONE);
  if (current === 0) {
    return reply("Chuỗi: 0 ngày. Hôm nay chưa có check-in hay việc xong.");
  }
  const tail = activeToday
    ? "Hôm nay đã được tính."
    : "Hôm nay chưa có check-in hay việc xong.";
  return reply(`Chuỗi: ${current} ngày. ${tail}`);
}

/** Slash command: reset at once, no confirmation. */
async function resetTasks(context: Context): Promise<Response> {
  const { env, now } = context;
  const { count, reply: text } = await performReset({
    db: env.DB,
    now,
    timeZone: env.TIMEZONE,
  });
  if (count > 0) notifyTasksChanged(context);
  return reply(text);
}

async function runCommand(context: Context, interaction: Interaction): Promise<Response> {
  const { name, options } = interaction.data ?? {};
  if (name === "streak") return showStreak(context);
  if (name === "reset") return resetTasks(context);
  if (name === "task") {
    const sub = options?.[0];
    const subOptions = sub?.options ?? [];
    switch (sub?.name) {
      case "add":
        return addTask(context, subOptions);
      case "done":
        return doneTask(context, subOptions);
      case "list":
        return listTasks(context);
      case "next":
        return nextTasks(context);
    }
  }
  return whisper("Không có lệnh này.");
}

/** Gợi ý việc chưa xong cho ô `task` của /task done; value là id. */
async function autocomplete(context: Context, interaction: Interaction): Promise<Response> {
  const sub = interaction.data?.options?.[0];
  const focused = sub?.options?.find((option) => option.focused);
  if (interaction.data?.name !== "task" || sub?.name !== "done" || focused?.name !== "task") {
    return choices([]);
  }
  const { env, today } = context;
  const query = typeof focused.value === "string" ? focused.value.trim() : "";
  const tasks =
    query === ""
      ? (await listOpenTasks(env.DB)).slice(0, MAX_CHOICES)
      : (await findTasks(env.DB, query, { limit: MAX_CHOICES })).map((match) => match.task);
  return choices(
    tasks.map((task) => {
      const due = task.dueDate ? ` (${formatDate(task.dueDate, today)})` : "";
      const label = truncate(`#${task.id} ${task.title}`, CHOICE_NAME_LIMIT - due.length);
      return { name: label + due, value: String(task.id) };
    }),
  );
}

/** Điểm vào cho Interactions Endpoint URL của Discord. Sai chữ ký trả 401. */
export async function handleInteraction(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  deps: InteractionDeps = {},
): Promise<Response> {
  if (request.method !== "POST") {
    return new Response("Method not allowed", { status: 405, headers: { Allow: "POST" } });
  }
  const body = await request.text();
  const valid = await verifyDiscordSignature({
    publicKey: env.DISCORD_PUBLIC_KEY,
    signature: request.headers.get(SIGNATURE_HEADER),
    timestamp: request.headers.get(TIMESTAMP_HEADER),
    body,
  });
  if (!valid) return new Response("Invalid request signature", { status: 401 });

  let interaction: Interaction;
  try {
    interaction = JSON.parse(body) as Interaction;
  } catch {
    return new Response("Invalid JSON", { status: 400 });
  }
  if (interaction?.type === InteractionType.PING) {
    return Response.json({ type: ResponseType.PONG });
  }

  const now = deps.now?.() ?? new Date();
  const context: Context = { env, ctx, deps, now, today: toLocalDate(now, env.TIMEZONE) };
  if (interaction?.type === InteractionType.COMMAND) {
    try {
      return await runCommand(context, interaction);
    } catch (error) {
      console.error("Slash command failed", error);
      return whisper("Lệnh trục trặc. Thử lại.");
    }
  }
  if (interaction?.type === InteractionType.AUTOCOMPLETE) {
    try {
      return await autocomplete(context, interaction);
    } catch (error) {
      console.error("Autocomplete failed", error);
      return choices([]);
    }
  }
  return new Response("Unsupported interaction type", { status: 400 });
}
