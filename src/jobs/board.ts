// Tin "bảng việc" được ghim ở #việc: tạo một lần, sau đó sửa tại chỗ.
import { claimJob, releaseJob } from "../db/job-runs";
import { getSetting, setSetting } from "../db/settings";
import { listOpenTasks } from "../db/tasks";
import { DiscordApiError, type DiscordMessage } from "../discord/rest";
import { renderBoard } from "../logic/board";
import { errorText, type Runtime } from "./runtime";

export const BOARD_MESSAGE_KEY = "board_message_id";
/** Nội dung đã đăng lần cuối, để biết bảng có cũ không mà khỏi gọi Discord. */
export const BOARD_CONTENT_KEY = "board_content";

const MAX_ROUNDS = 3;
const CREATE_LOCK_MS = 5 * 60_000;

async function render({ env, now }: Runtime): Promise<string> {
  return renderBoard(await listOpenTasks(env.DB), now, env.TIMEZONE);
}

// Ghim lỗi (thiếu quyền, kênh đã đủ tin ghim) không được làm hỏng việc cập nhật bảng.
async function ensurePinned({ env, rest }: Runtime, message: DiscordMessage): Promise<void> {
  if (message.pinned) return;
  try {
    await rest.pinMessage(env.CHANNEL_TASKS_ID, message.id);
  } catch (error) {
    console.error("[board] chưa ghim được bảng việc (cần quyền Pin Messages):", errorText(error));
  }
}

async function publish(runtime: Runtime, content: string): Promise<void> {
  const { env, rest, now } = runtime;
  const existing = await getSetting(env.DB, BOARD_MESSAGE_KEY);
  if (existing !== null) {
    try {
      const message = await rest.editMessage(env.CHANNEL_TASKS_ID, existing, content);
      await setSetting(env.DB, BOARD_CONTENT_KEY, content, now);
      await ensurePinned(runtime, message);
      return;
    } catch (error) {
      // 404: tin bảng đã bị xoá (hoặc đổi kênh), tạo tin mới.
      if (!(error instanceof DiscordApiError && error.status === 404)) throw error;
    }
  }

  // Hai lượt chạy cùng lúc không được tạo hai bảng. Khoá theo khung 5 phút để một lượt
  // chết giữa chừng không chặn mãi.
  const lock = `board:create:${existing ?? "first"}:${Math.floor(now.getTime() / CREATE_LOCK_MS)}`;
  if (!(await claimJob(env.DB, lock, now))) return;
  let message: DiscordMessage;
  try {
    message = await rest.sendMessage(env.CHANNEL_TASKS_ID, content);
    await setSetting(env.DB, BOARD_MESSAGE_KEY, message.id, now);
    await setSetting(env.DB, BOARD_CONTENT_KEY, content, now);
  } catch (error) {
    await releaseJob(env.DB, lock);
    throw error;
  }
  await ensurePinned(runtime, message);
}

/** Tạo hoặc sửa bảng việc, ghim nếu chưa ghim. Ném lỗi nếu Discord từ chối. */
export async function updateBoard(runtime: Runtime): Promise<void> {
  let content = await render(runtime);
  for (let round = 0; round < MAX_ROUNDS; round++) {
    await publish(runtime, content);
    // Việc có thể đổi trong lúc đang gửi (hai tin nhắn liền nhau): đăng lại bản mới nhất.
    const latest = await render(runtime);
    if (latest === content) return;
    content = latest;
  }
}

/** Như `updateBoard` nhưng chỉ log lỗi, dùng sau khi việc chính đã xong. */
export async function updateBoardSafely(runtime: Runtime): Promise<void> {
  try {
    await updateBoard(runtime);
  } catch (error) {
    console.error("[board] không cập nhật được bảng việc:", errorText(error));
  }
}

/**
 * Cron gọi mỗi lượt: sửa bảng khi đã sang ngày mới hoặc lần cập nhật trước bị lỗi.
 * Chưa có bảng hoặc bảng còn đúng thì chỉ đọc D1.
 */
export async function refreshBoardIfStale(runtime: Runtime): Promise<void> {
  const { DB } = runtime.env;
  if ((await getSetting(DB, BOARD_MESSAGE_KEY)) === null) return;
  if ((await render(runtime)) === (await getSetting(DB, BOARD_CONTENT_KEY))) return;
  await updateBoard(runtime);
}
