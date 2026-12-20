// Đọc D1 rồi dựng ngữ cảnh cho lời gọi AI (luật chọn dữ liệu nằm ở src/logic/context.ts).
import { listCheckins } from "../db/checkins";
import { getRecentMessages } from "../db/messages";
import { getStateDoc } from "../db/state-doc";
import { listOpenTasks } from "../db/tasks";
import { CONTEXT_CHECKIN_DAYS, CONTEXT_MESSAGE_LIMIT, buildContext } from "../logic/context";
import { addDays, localDateOf } from "../logic/time";
import { getLastReset } from "./reset";
import type { Runtime } from "./runtime";

/** `excludeMessageId`: tin đang được trả lời, đã đưa riêng cho model nên không lặp lại. */
export async function loadContext(
  { env, now }: Runtime,
  options: { excludeMessageId?: string } = {},
): Promise<string> {
  const today = localDateOf(now, env.TIMEZONE);
  const [tasks, checkins, stateDoc, recent, lastReset] = await Promise.all([
    listOpenTasks(env.DB),
    listCheckins(env.DB, addDays(today, 1 - CONTEXT_CHECKIN_DAYS), today),
    getStateDoc(env.DB),
    getRecentMessages(env.DB, { limit: CONTEXT_MESSAGE_LIMIT + 1 }),
    getLastReset(env.DB),
  ]);
  return buildContext({
    now,
    tasks,
    checkins,
    stateDoc,
    lastReset,
    messages: recent.filter((message) => message.id !== options.excludeMessageId),
    coacheeUserId: env.COACHEE_USER_ID,
    timeZone: env.TIMEZONE,
  });
}
