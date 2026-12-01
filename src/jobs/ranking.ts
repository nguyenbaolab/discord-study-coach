// Nối hàm xếp hạng của src/logic vào hai kiểu "ranker" khác nhau của slash và AI.
import type { RankNextTasks as AiRanker } from "../ai/tools";
import type { RankNextTasks as SlashRanker } from "../discord/interactions";
import { rankNextTasks } from "../logic/next";

/** Cho `/task next`. */
export function slashRanker(timeZone: string): SlashRanker {
  return (tasks, now) => rankNextTasks(tasks, now, { timeZone });
}

/**
 * Cho tool `suggest_next`. Cô ấy nói đang rảnh bao nhiêu phút thì chỉ giữ việc vừa
 * khoảng đó (thứ tự không đổi); không việc nào vừa thì trả cả danh sách.
 */
export const suggestRanker: AiRanker = (tasks, { now, timeZone, availableMinutes }) => {
  const ranked = rankNextTasks(tasks, now, { timeZone });
  const fitting =
    availableMinutes === null
      ? ranked
      : ranked.filter((item) => item.estimateMinutes <= availableMinutes);
  return (fitting.length > 0 ? fitting : ranked).map((item) => item.task);
};
