// Nội dung tin nhắn bảng việc được ghim ở #việc.
// Chỉ phụ thuộc danh sách việc và ngày local, nên so được chuỗi cũ/mới để khỏi sửa tin thừa.
// Tiêu đề việc là chữ người dùng nhập: khi gửi nên đặt allowed_mentions rỗng.

import type { Task } from "../db/tasks";
import {
  DISCORD_MESSAGE_LIMIT,
  compareByDue,
  effortParts,
  formatShortDate,
  oneLine,
  truncate,
  weekdayName,
} from "./format";
import { DEFAULT_TIME_ZONE, localDateOf } from "./time";

const MAX_TITLE = 100;

interface Group {
  heading: string;
  lines: string[];
}

function boardLine(task: Task, showDue: boolean): string {
  const due = showDue && task.dueDate !== null ? [`hạn ${formatShortDate(task.dueDate)}`] : [];
  const parts = [...due, ...effortParts(task)];
  const details = parts.length > 0 ? ` — ${parts.join(" · ")}` : "";
  return `• #${task.id} ${truncate(oneLine(task.title), MAX_TITLE)}${details}`;
}

/** Tối đa 2000 ký tự; thiếu chỗ thì mỗi nhóm hiện một phần và ghi số việc còn lại. */
export function renderBoard(
  tasks: readonly Task[],
  now: Date,
  timeZone: string = DEFAULT_TIME_ZONE,
): string {
  const today = localDateOf(now, timeZone);
  const header = `📋 **Bảng việc** — ${weekdayName(today)} ${today.slice(8, 10)}/${today.slice(5, 7)}`;
  const open = tasks.filter((task) => task.status === "open").sort(compareByDue);
  if (open.length === 0) {
    return `${header}\n\nHiện không có việc nào đang mở. Cứ thong thả, muốn thêm thì nhắn mình nhé 🌿`;
  }

  const group = (heading: string, match: (due: string | null) => boolean, showDue: boolean) => ({
    heading,
    lines: open.filter((t) => match(t.dueDate)).map((t) => boardLine(t, showDue)),
  });
  const overdue = group(
    "🌱 **Đã qua hạn** (khi nào sẵn sàng thì làm, dời hạn cũng được)",
    (due) => due !== null && due < today,
    true,
  );
  const dueToday = group("📌 **Hôm nay**", (due) => due === today, false);
  const upcoming = group("🗓️ **Sắp tới**", (due) => due !== null && due > today, true);
  const noDue = group("💭 **Chưa có hạn**", (due) => due === null, false);
  const displayed: Group[] = [overdue, dueToday, upcoming, noDue].filter((g) => g.lines.length > 0);
  // Thứ tự được ưu tiên chỗ khi bảng quá dài.
  const priority = [dueToday, overdue, upcoming, noDue].filter((g) => g.lines.length > 0);

  const shown = new Map<Group, number>(displayed.map((g) => [g, 0]));
  const render = (): string => {
    const blocks = displayed.map((g) => {
      const count = shown.get(g)!;
      const hidden = g.lines.length - count;
      const more = hidden > 0 ? [`… và ${hidden} việc nữa`] : [];
      return [g.heading, ...g.lines.slice(0, count), ...more].join("\n");
    });
    return [header, ...blocks].join("\n\n");
  };

  // Chia chỗ xoay vòng, mỗi lượt mỗi nhóm thêm một dòng.
  const growing = new Set(priority);
  while (growing.size > 0) {
    for (const g of priority) {
      if (!growing.has(g)) continue;
      const count = shown.get(g)!;
      if (count === g.lines.length) {
        growing.delete(g);
        continue;
      }
      shown.set(g, count + 1);
      if (render().length > DISCORD_MESSAGE_LIMIT) {
        shown.set(g, count);
        growing.delete(g);
      }
    }
  }
  return render();
}
