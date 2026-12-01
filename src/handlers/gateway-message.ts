import type { Env } from "../env";

/** Phần cần dùng của payload `MESSAGE_CREATE` từ Discord Gateway (giữ nguyên tên trường gốc). */
export interface GatewayMessage {
  id: string;
  channel_id: string;
  guild_id?: string;
  author: {
    id: string;
    username: string;
    global_name?: string | null;
    bot?: boolean;
  };
  content: string;
  /** ISO 8601 do Discord gửi, ví dụ "2026-12-01T10:00:00.000000+00:00". */
  timestamp: string;
}

// TODO(task 028): lưu tin nhắn và trả lời bằng AI khi phù hợp.
export async function handleGatewayMessage(
  _env: Env,
  _msg: GatewayMessage,
): Promise<void> {}
