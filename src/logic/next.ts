// Xếp hạng "làm gì tiếp". Tất định, không gọi AI.
//
// score = độ gấp + độ hợp với lúc này.
//
// Độ gấp:
//   không hạn : 0
//   quá hạn   : 75 (không tăng theo số ngày, không dồn ép)
//   còn hạn   : 60 / (1 + số ngày còn lại) + 80 × áp lực
//   áp lực    = thời gian cần làm / thời gian học còn được đến hết ngày hạn, tối đa 1.
//               Mỗi ngày tính 240 phút trong khung 08:00–22:00; hôm nay chỉ tính phần
//               còn lại trước 22:00 (tối thiểu 30 để việc nhỏ lúc khuya không bị coi là gấp).
//
// Độ hợp (giờ local): sáng 05–12 ưu tiên việc khó; tối 17–22 và khuya ưu tiên việc dễ,
// việc ngắn (<= 30 phút), trừ điểm việc khó nếu nó chưa gấp. Việc dài hơn thời gian
// còn lại trong ngày và trên 30 phút (mà không phải hạn hôm nay hay quá hạn) bị trừ điểm.
//
// Thiếu ước tính: 30 / 60 / 120 phút theo độ phức tạp 1 / 2 / 3.
// Thiếu độ phức tạp: coi là 2 (nên thiếu cả hai là 60 phút).

import type { Task, TaskComplexity } from "../db/tasks";
import { compareByDue } from "./format";
import { DEFAULT_TIME_ZONE, diffDays, toLocalDateTime } from "./time";

export const DEFAULT_COMPLEXITY: TaskComplexity = 2;
export const DEFAULT_ESTIMATE_MINUTES: Readonly<Record<TaskComplexity, number>> = {
  1: 30,
  2: 60,
  3: 120,
};

const DAILY_FOCUS_MINUTES = 240;
const DAY_START = 8 * 60;
const DAY_END = 22 * 60;
const MIN_TODAY_MINUTES = 30;
const QUICK_TASK_MINUTES = 30;
const LOW_TIME_MINUTES = 90;
const TIGHT_PRESSURE = 0.5;

export type DayPeriod = "morning" | "afternoon" | "evening" | "night";

export type ReasonCode =
  | "overdue"
  | "due_today"
  | "due_tomorrow"
  | "due_soon"
  | "due_later"
  | "no_due_date"
  | "time_tight"
  | "hard_task_morning"
  | "light_task_evening"
  | "quick_task"
  | "hard_task_late"
  | "longer_than_today"
  | "estimate_defaulted";

/** Nhãn tiếng Việt cho nơi hiển thị không qua AI (ví dụ /task next). */
export const REASON_LABELS: Readonly<Record<ReasonCode, string>> = {
  overdue: "đã qua hạn",
  due_today: "hạn hôm nay",
  due_tomorrow: "hạn ngày mai",
  due_soon: "sắp đến hạn",
  due_later: "hạn còn xa",
  no_due_date: "chưa có hạn",
  time_tight: "thời gian khá sát",
  hard_task_morning: "việc khó, hợp buổi sáng",
  light_task_evening: "việc nhẹ, hợp buổi tối",
  quick_task: "làm nhanh được",
  hard_task_late: "việc khó, để lúc tỉnh táo thì hơn",
  longer_than_today: "dài hơn thời gian còn lại hôm nay",
  estimate_defaulted: "chưa có ước tính, tạm tính mặc định",
};

export interface RankedTask {
  task: Task;
  score: number;
  /** Lý do về hạn đứng đầu. */
  reasons: ReasonCode[];
  /** Số phút dùng để tính (có thể là mặc định). */
  estimateMinutes: number;
}

export interface RankOptions {
  timeZone?: string;
}

export function dayPeriod(hour: number): DayPeriod {
  if (hour >= 5 && hour < 12) return "morning";
  if (hour >= 12 && hour < 17) return "afternoon";
  if (hour >= 17 && hour < 22) return "evening";
  return "night";
}

interface Moment {
  today: string;
  period: DayPeriod;
  /** Phút học còn được tính cho hôm nay. */
  todayFocus: number;
  /** Phút đồng hồ còn lại đến 22:00. */
  untilDayEnd: number;
}

function scoreTask(task: Task, moment: Moment): RankedTask {
  const complexity = task.complexity ?? DEFAULT_COMPLEXITY;
  const estimate = task.estimateMinutes ?? DEFAULT_ESTIMATE_MINUTES[complexity];
  const reasons: ReasonCode[] = [];
  let score = 0;
  let tight = false;
  let mustDoNow = false;

  if (task.dueDate === null) {
    reasons.push("no_due_date");
  } else {
    const daysLeft = diffDays(moment.today, task.dueDate);
    if (daysLeft < 0) {
      score += 75;
      mustDoNow = true;
      reasons.push("overdue");
    } else {
      const available = Math.max(
        MIN_TODAY_MINUTES,
        moment.todayFocus + daysLeft * DAILY_FOCUS_MINUTES,
      );
      const pressure = Math.min(1, estimate / available);
      score += 60 / (1 + daysLeft) + 80 * pressure;
      tight = pressure >= TIGHT_PRESSURE;
      mustDoNow = daysLeft === 0;
      reasons.push(
        daysLeft === 0
          ? "due_today"
          : daysLeft === 1
            ? "due_tomorrow"
            : daysLeft <= 3
              ? "due_soon"
              : "due_later",
      );
      if (tight) reasons.push("time_tight");
    }
  }

  const late = moment.period === "evening" || moment.period === "night";
  if (moment.period === "morning") {
    score += complexity === 3 ? 25 : complexity === 2 ? 12 : 0;
    if (complexity === 3) reasons.push("hard_task_morning");
  } else if (moment.period === "afternoon") {
    score += complexity === 3 ? 8 : complexity === 2 ? 10 : 6;
  } else if (complexity === 1) {
    score += 20;
    reasons.push("light_task_evening");
  } else if (complexity === 2) {
    score += 8;
  } else if (!tight) {
    score -= 10;
    reasons.push("hard_task_late");
  }

  const lowTime = late || moment.untilDayEnd <= LOW_TIME_MINUTES;
  if (lowTime && estimate <= QUICK_TASK_MINUTES) {
    score += 10;
    reasons.push("quick_task");
  }
  // Việc ngắn không bao giờ bị coi là quá dài, kể cả sau 22:00.
  if (!mustDoNow && estimate > Math.max(moment.untilDayEnd, QUICK_TASK_MINUTES)) {
    score -= 15;
    reasons.push("longer_than_today");
  }
  if (task.estimateMinutes === null) reasons.push("estimate_defaulted");

  return { task, score: Math.round(score * 100) / 100, reasons, estimateMinutes: estimate };
}

/** Việc chưa xong, điểm cao trước; bằng điểm thì hạn sớm rồi id nhỏ. */
export function rankNextTasks(
  tasks: readonly Task[],
  now: Date,
  options: RankOptions = {},
): RankedTask[] {
  const local = toLocalDateTime(now, options.timeZone ?? DEFAULT_TIME_ZONE);
  const untilDayEnd = Math.max(0, DAY_END - Math.max(local.minutesOfDay, DAY_START));
  const moment: Moment = {
    today: local.date,
    period: dayPeriod(local.hour),
    todayFocus: Math.min(DAILY_FOCUS_MINUTES, untilDayEnd),
    untilDayEnd,
  };
  return tasks
    .filter((task) => task.status === "open")
    .map((task) => scoreTask(task, moment))
    .sort((a, b) => b.score - a.score || compareByDue(a.task, b.task));
}

/** `n` gợi ý đứng đầu (mặc định 3). */
export function topSuggestions(
  tasks: readonly Task[],
  now: Date,
  n = 3,
  options: RankOptions = {},
): RankedTask[] {
  return rankNextTasks(tasks, now, options).slice(0, Math.max(0, n));
}
