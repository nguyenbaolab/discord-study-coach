// Reset: set every open task aside and start over. Nothing is deleted.
//
// What a reset does:
//   * Open tasks get status "reset" and a reset time. Done and expired rows stay as they were.
//   * Reset rows drop out of reminders (their own reminder times included), progress questions,
//     the day lock, the board, the weekly summary, suggestions and the AI context, because all
//     of those read open rows only.
//   * The committed task and the "you missed yesterday" question are forgotten.
//   * Today's standing tasks count as made, so cron does not put them back today.
//     Tomorrow they are created as usual.
//   * An active pause (sick or crisis) is left alone.
import { deleteSetting, getSetting, setSetting } from "../db/settings";
import { listOpenTasks, resetOpenTasks } from "../db/tasks";
import {
  classifyAnswer,
  classifyReset,
  RESET_DECLINED,
  renderResetConfirm,
  renderResetDone,
} from "../logic/reset";
import { localDateOf } from "../logic/time";
import { dropCommitment } from "./commitment";
import { getActivePause, type PauseClock } from "./pause";
import { clearMissedStanding, suppressStandingToday } from "./standing";

const PENDING_KEY = "reset_pending";
const LAST_RESET_KEY = "last_reset";
/** How long "reset?" waits for her answer. */
export const RESET_CONFIRM_TTL_MS = 10 * 60_000;

interface PendingReset {
  channelId: string;
  expiresAt: string;
}

export interface LastReset {
  /** UTC ISO. */
  at: string;
  count: number;
}

export interface ResetOutcome {
  /** Open tasks that were set aside. */
  count: number;
  /** Text to send. */
  reply: string;
}

/** Set every open task aside and send the bot back to a clean day. */
export async function performReset(clock: PauseClock): Promise<ResetOutcome> {
  const { db, now, timeZone } = clock;
  const tasks = await resetOpenTasks(db, now);
  const today = localDateOf(now, timeZone);
  await deleteSetting(db, PENDING_KEY);
  await dropCommitment(db);
  await clearMissedStanding(db, today);
  await suppressStandingToday(db, today, now);
  const last: LastReset = { at: now.toISOString(), count: tasks.length };
  await setSetting(db, LAST_RESET_KEY, JSON.stringify(last), now);
  const paused = (await getActivePause(clock)) !== null;
  return { count: tasks.length, reply: renderResetDone(tasks.length, paused) };
}

/** The latest reset, for the AI context. */
export async function getLastReset(db: D1Database): Promise<LastReset | null> {
  const raw = await getSetting(db, LAST_RESET_KEY);
  if (raw === null) return null;
  try {
    const last = JSON.parse(raw) as LastReset;
    return typeof last.at === "string" && Number.isFinite(last.count) ? last : null;
  } catch {
    return null;
  }
}

/** The waiting confirmation, or null. An expired one is deleted. */
async function getPending(db: D1Database, now: Date): Promise<PendingReset | null> {
  const raw = await getSetting(db, PENDING_KEY);
  if (raw === null) return null;
  try {
    const pending = JSON.parse(raw) as PendingReset;
    if (Date.parse(pending.expiresAt) > now.getTime()) return pending;
  } catch {
    // Unreadable: treat as gone.
  }
  await deleteSetting(db, PENDING_KEY);
  return null;
}

export interface ResetReply {
  reply: string;
  /** True if tasks were set aside, so the board needs a refresh. */
  tasksChanged: boolean;
}

/**
 * Handle one message from her before it goes to the model. Returns null when it has
 * nothing to do with a reset.
 *
 * A clear command resets at once. A doubtful one asks first, once, if anything is open.
 * Her next message in that channel settles the question: yes resets, no keeps, anything
 * else drops the question and is handled as a normal message. After 10 minutes it lapses.
 */
export async function handleResetMessage(
  clock: PauseClock,
  message: { channelId: string; text: string },
): Promise<ResetReply | null> {
  const { db, now } = clock;
  const pending = await getPending(db, now);
  if (pending !== null && pending.channelId === message.channelId) {
    await deleteSetting(db, PENDING_KEY);
    const answer = classifyAnswer(message.text);
    if (answer === "yes") return reset(clock);
    if (answer === "no") return { reply: RESET_DECLINED, tasksChanged: false };
  }

  const intent = classifyReset(message.text);
  if (intent === "clear") return reset(clock);
  if (intent === "ambiguous") {
    const open = await listOpenTasks(db);
    // Nothing to lose and nothing to ask: leave the message to the normal chat.
    if (open.length === 0) return null;
    const expiresAt = new Date(now.getTime() + RESET_CONFIRM_TTL_MS).toISOString();
    const waiting: PendingReset = { channelId: message.channelId, expiresAt };
    await setSetting(db, PENDING_KEY, JSON.stringify(waiting), now);
    return { reply: renderResetConfirm(open.length), tasksChanged: false };
  }
  return null;
}

async function reset(clock: PauseClock): Promise<ResetReply> {
  const { count, reply } = await performReset(clock);
  return { reply, tasksChanged: count > 0 };
}
