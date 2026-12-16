// Fixed check-in lines. No model call.

import { oneLine, truncate } from "./format";

export const PROGRESS_QUESTION = "Làm được gì, tới đâu rồi?";

const PROGRESS_VARIANTS = [
  PROGRESS_QUESTION,
  `${PROGRESS_QUESTION} Nêu việc và phần còn lại.`,
  `${PROGRESS_QUESTION} Chưa xong thì nói lý do và giờ xong.`,
  `${PROGRESS_QUESTION} Chốt việc đang làm.`,
] as const;

function hash(text: string): number {
  let value = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    value = Math.imul(value ^ text.charCodeAt(i), 0x01000193);
  }
  return value >>> 0;
}

/** Progress question for one slot. Same slot and date always pick the same line. */
export function renderProgressCheck(slot: string, localDate: string): string {
  const line = PROGRESS_VARIANTS[hash(`${slot}:${localDate}`) % PROGRESS_VARIANTS.length]!;
  return `${slot}. ${line}`;
}

export function renderDayLock(
  slot: string,
  tasks: readonly { id: number; title: string }[],
): string {
  if (tasks.length === 0) {
    return `${slot}. Chốt việc hôm nay: chưa có việc chính nào đang mở.`;
  }
  const lines = tasks
    .map((task) => `• #${task.id} ${truncate(oneLine(task.title), 150)}`)
    .join("\n");
  return `${slot}. Chốt việc hôm nay:\n${lines}\nLàm các việc này trong hôm nay. Xong việc nào thì báo.`;
}
