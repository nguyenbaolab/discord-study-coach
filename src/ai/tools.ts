import {
  completeTask,
  createTask,
  findTasks,
  listOpenTasks,
  searchArchive,
  updateTask,
  type Task,
  type TaskComplexity,
  type TaskPatch,
} from "../db";
import { toLocalDate } from "../time";
import { clampText, type ToolDefinition } from "./client";
import { addDays, formatLocalDateTime, localTimeToUtc } from "./local-time";

export interface RankContext {
  now: Date;
  timeZone: string;
  /** Số phút cô ấy nói đang rảnh; null nếu không nói. */
  availableMinutes: number | null;
}

/** Hàm xếp hạng thuần (task 025 viết, task 028 nối). Việc nên làm trước đứng đầu. */
export type RankNextTasks = (
  tasks: Task[],
  context: RankContext,
) => readonly Task[] | Promise<readonly Task[]>;

export interface ToolContext {
  db: D1Database;
  timeZone: string;
  now: Date;
  rankNextTasks?: RankNextTasks;
}

export interface ToolOutcome {
  /** JSON gửi lại cho model. */
  content: string;
  isError: boolean;
  /** Bảng việc đã thay đổi. */
  tasksChanged: boolean;
}

const MAX_LISTED_TASKS = 40;
const MAX_SUGGESTIONS = 3;
const ARCHIVE_LIMIT = 5;
const ARCHIVE_ENTRY_CHARS = 500;

const taskRef = {
  type: "string",
  description: 'Id của việc (ví dụ "12") hoặc tên gần đúng.',
};
const dueDate = { type: "string", description: "Ngày hạn YYYY-MM-DD." };
const estimate = {
  type: "integer",
  minimum: 1,
  description: "Số phút ước tính. Nếu cô ấy không nói thì tự ước lượng.",
};
const complexity = {
  type: "integer",
  enum: [1, 2, 3],
  description: "Độ phức tạp: 1 dễ, 2 vừa, 3 khó. Nếu cô ấy không nói thì tự ước lượng.",
};

function define(
  name: string,
  description: string,
  properties: Record<string, unknown>,
  required: string[] = [],
): ToolDefinition {
  return {
    name,
    description,
    input_schema: { type: "object", properties, required, additionalProperties: false },
  };
}

export const TOOL_DEFINITIONS: ToolDefinition[] = [
  define(
    "add_task",
    "Thêm một việc mới cho cô ấy. Sau khi thêm, nói lại thời gian ước tính và độ khó nếu bạn tự ước lượng.",
    {
      title: { type: "string", description: "Tên việc, ngắn gọn." },
      due_date: dueDate,
      remind_at_local: {
        type: "string",
        description:
          'Chỉ khi cô ấy muốn được nhắc: "HH:MM" hoặc "YYYY-MM-DD HH:MM", giờ địa phương.',
      },
      estimate_minutes: estimate,
      complexity,
    },
    ["title", "estimate_minutes", "complexity"],
  ),
  define("list_tasks", "Xem các việc chưa xong.", {}),
  define("complete_task", "Đánh dấu một việc đã xong.", { task: taskRef }, ["task"]),
  define(
    "update_task",
    "Sửa thời gian ước tính, độ phức tạp hoặc hạn của một việc chưa xong. Chỉ truyền trường cần đổi.",
    {
      task: taskRef,
      estimate_minutes: estimate,
      complexity,
      due_date: { type: "string", description: 'Ngày hạn mới YYYY-MM-DD, hoặc "none" để bỏ hạn.' },
    },
    ["task"],
  ),
  define(
    "set_reminder",
    "Đặt giờ nhắc riêng cho một việc chưa xong.",
    {
      task: taskRef,
      time: { type: "string", description: 'Giờ địa phương, ví dụ "15:00".' },
      date: {
        type: "string",
        description: "YYYY-MM-DD. Bỏ trống: lần gần nhất tới giờ đó (hôm nay hoặc ngày mai).",
      },
    },
    ["task", "time"],
  ),
  define(
    "search_archive",
    "Tìm theo từ khoá trong kho lưu trữ (chuyện cũ, ghi chú các tuần trước).",
    { query: { type: "string", description: "Vài từ khoá." } },
    ["query"],
  ),
  define(
    "suggest_next",
    'Lấy các việc nên làm tiếp, đã xếp thứ tự sẵn. Dùng khi cô ấy hỏi kiểu "làm gì tiếp?".',
    {
      available_minutes: {
        type: "integer",
        minimum: 1,
        description: "Số phút đang rảnh, chỉ khi cô ấy nói.",
      },
    },
  ),
];

/** Bỏ suggest_next khi người gọi không đưa hàm xếp hạng. */
export function toolDefinitions(options: { canSuggest: boolean }): ToolDefinition[] {
  return options.canSuggest
    ? TOOL_DEFINITIONS
    : TOOL_DEFINITIONS.filter((tool) => tool.name !== "suggest_next");
}

type Input = Record<string, unknown>;

function ok(data: unknown, tasksChanged = false): ToolOutcome {
  return { content: JSON.stringify(data), isError: false, tasksChanged };
}

function fail(message: string): ToolOutcome {
  return { content: JSON.stringify({ error: message }), isError: true, tasksChanged: false };
}

/** Chuỗi không rỗng; undefined nếu không truyền. */
function optionalString(input: Input, key: string): string | undefined {
  const value = input[key];
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string" && typeof value !== "number") {
    throw new RangeError(`${key} must be a string`);
  }
  return String(value).trim() || undefined;
}

function requiredString(input: Input, key: string): string {
  const value = optionalString(input, key);
  if (value === undefined) throw new RangeError(`${key} is required`);
  return value;
}

function optionalNumber(input: Input, key: string): number | undefined {
  const value = input[key];
  if (value === undefined || value === null || value === "") return undefined;
  const number = Number(value);
  if (!Number.isInteger(number) || number < 1) {
    throw new RangeError(`${key} must be a positive integer`);
  }
  return number;
}

function taskView(task: Task, timeZone: string) {
  return {
    id: task.id,
    title: task.title,
    due_date: task.dueDate,
    estimate_minutes: task.estimateMinutes,
    complexity: task.complexity,
    remind_at_local:
      task.remindAt && !task.remindSentAt
        ? formatLocalDateTime(new Date(task.remindAt), timeZone)
        : null,
  };
}

/** Thời điểm nhắc trong tương lai; không có ngày thì lấy lần gần nhất tới giờ đó. */
function reminderInstant(time: string, date: string | undefined, context: ToolContext): Date {
  const today = toLocalDate(context.now, context.timeZone);
  let at = localTimeToUtc(date ?? today, time, context.timeZone);
  if (date === undefined && at <= context.now) {
    at = localTimeToUtc(addDays(today, 1), time, context.timeZone);
  }
  if (at <= context.now) {
    throw new RangeError("Reminder time is in the past");
  }
  return at;
}

/** Một việc chưa xong khớp rõ ràng, hoặc câu trả lời yêu cầu hỏi lại. */
async function resolveTask(
  context: ToolContext,
  query: string,
): Promise<{ task: Task } | { outcome: ToolOutcome }> {
  const matches = await findTasks(context.db, query);
  const best = matches[0];
  if (!best) {
    return { outcome: fail("Không tìm thấy việc chưa xong nào khớp. Có thể xem bằng list_tasks.") };
  }
  const strong = matches.filter((match) => match.score >= 60);
  // Khớp id hoặc nguyên tiêu đề và không có việc nào ngang điểm thì chọn luôn.
  const uniqueExact = best.score >= 90 && (matches[1]?.score ?? 0) < best.score;
  if (uniqueExact || (strong.length === 1 && best.score >= 60)) {
    return { task: best.task };
  }
  const candidates = (strong.length > 0 ? strong : matches).map((match) =>
    taskView(match.task, context.timeZone),
  );
  return {
    outcome: ok({
      status: "need_clarification",
      note: "Chưa đổi gì cả. Hãy hỏi lại cô ấy muốn việc nào.",
      candidates,
    }),
  };
}

type Handler = (input: Input, context: ToolContext) => Promise<ToolOutcome>;

const HANDLERS: Record<string, Handler> = {
  async add_task(input, context) {
    const remind = optionalString(input, "remind_at_local");
    let remindAt: Date | null = null;
    if (remind !== undefined) {
      const match = /^(?:(\d{4}-\d{2}-\d{2})[ T])?(\d{1,2}:\d{2})$/.exec(remind);
      if (!match) throw new RangeError('remind_at_local must be "HH:MM" or "YYYY-MM-DD HH:MM"');
      remindAt = reminderInstant(match[2]!, match[1], context);
    }
    const task = await createTask(
      context.db,
      {
        title: requiredString(input, "title"),
        dueDate: optionalString(input, "due_date") ?? null,
        estimateMinutes: optionalNumber(input, "estimate_minutes") ?? null,
        complexity: (optionalNumber(input, "complexity") as TaskComplexity | undefined) ?? null,
        remindAt,
      },
      context.now,
    );
    return ok({ status: "added", task: taskView(task, context.timeZone) }, true);
  },

  async list_tasks(_input, context) {
    const tasks = await listOpenTasks(context.db);
    return ok({
      total: tasks.length,
      tasks: tasks.slice(0, MAX_LISTED_TASKS).map((task) => taskView(task, context.timeZone)),
    });
  },

  async complete_task(input, context) {
    const found = await resolveTask(context, requiredString(input, "task"));
    if ("outcome" in found) return found.outcome;
    const done = await completeTask(context.db, found.task.id, {
      doneDate: toLocalDate(context.now, context.timeZone),
      now: context.now,
    });
    if (!done) return fail("Việc này đã được đánh dấu xong từ trước.");
    return ok({ status: "completed", task: { id: done.id, title: done.title } }, true);
  },

  async update_task(input, context) {
    const reference = requiredString(input, "task");
    const patch: TaskPatch = {};
    const minutes = optionalNumber(input, "estimate_minutes");
    const level = optionalNumber(input, "complexity");
    const due = optionalString(input, "due_date");
    if (minutes !== undefined) patch.estimateMinutes = minutes;
    if (level !== undefined) patch.complexity = level as TaskComplexity;
    if (due !== undefined) patch.dueDate = due === "none" ? null : due;
    if (Object.keys(patch).length === 0) {
      return fail("Chưa có trường nào để sửa (estimate_minutes, complexity, due_date).");
    }
    const found = await resolveTask(context, reference);
    if ("outcome" in found) return found.outcome;
    const task = await updateTask(context.db, found.task.id, patch);
    if (!task) return fail("Không còn việc này.");
    return ok({ status: "updated", task: taskView(task, context.timeZone) }, true);
  },

  async set_reminder(input, context) {
    const at = reminderInstant(
      requiredString(input, "time"),
      optionalString(input, "date"),
      context,
    );
    const found = await resolveTask(context, requiredString(input, "task"));
    if ("outcome" in found) return found.outcome;
    const task = await updateTask(context.db, found.task.id, { remindAt: at });
    if (!task) return fail("Không còn việc này.");
    return ok({ status: "reminder_set", task: taskView(task, context.timeZone) }, true);
  },

  async search_archive(input, context) {
    const entries = await searchArchive(context.db, requiredString(input, "query"), {
      limit: ARCHIVE_LIMIT,
    });
    return ok({
      results: entries.map((entry) => ({
        date: toLocalDate(new Date(entry.createdAt), context.timeZone),
        content: clampText(entry.content, ARCHIVE_ENTRY_CHARS),
        tags: entry.tags,
      })),
    });
  },

  async suggest_next(input, context) {
    if (!context.rankNextTasks) return fail("Chưa có chức năng gợi ý việc.");
    const availableMinutes = optionalNumber(input, "available_minutes") ?? null;
    const ranked = await context.rankNextTasks(await listOpenTasks(context.db), {
      now: context.now,
      timeZone: context.timeZone,
      availableMinutes,
    });
    return ok({
      note: "Diễn đạt đúng theo thứ tự này, không xếp lại, không thêm việc khác.",
      suggestions: ranked
        .slice(0, MAX_SUGGESTIONS)
        .map((task) => taskView(task, context.timeZone)),
    });
  },
};

/** Chạy một tool. Không ném lỗi: mọi lỗi trả về cho model dưới dạng isError. */
export async function executeTool(
  name: string,
  input: unknown,
  context: ToolContext,
): Promise<ToolOutcome> {
  const handler = Object.hasOwn(HANDLERS, name) ? HANDLERS[name] : undefined;
  if (!handler) return fail(`Unknown tool: ${name}`);
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return fail("Tool input must be an object");
  }
  try {
    return await handler(input as Input, context);
  } catch (error) {
    // RangeError là lỗi dữ liệu đầu vào, model có thể sửa; lỗi khác chỉ báo chung.
    if (error instanceof RangeError) return fail(error.message);
    console.error(`Tool ${name} failed`, error);
    return fail("Công cụ gặp lỗi, chưa chắc thay đổi đã được lưu.");
  }
}
