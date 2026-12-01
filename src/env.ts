import type { GatewayDO } from "./gateway/gateway-do";

/** Binding, biến và secret của Worker. Khai báo phải khớp `wrangler.jsonc`. */
export interface Env {
  // Binding
  DB: D1Database;
  GATEWAY: DurableObjectNamespace<GatewayDO>;

  // vars (không bí mật), khai báo trong wrangler.jsonc
  GUILD_ID: string;
  /** Người được coach: việc, check-in, streak là của người này. */
  COACHEE_USER_ID: string;
  OWNER_USER_ID: string;
  CHANNEL_TASKS_ID: string;
  CHANNEL_CHECKIN_ID: string;
  CHANNEL_CHAT_ID: string;
  CHANNEL_WEEKLY_ID: string;
  /** Tên múi giờ IANA, ví dụ "Europe/Helsinki". */
  TIMEZONE: string;

  // Secret, đặt bằng `wrangler secret put`
  DISCORD_BOT_TOKEN: string;
  DISCORD_PUBLIC_KEY: string;
  DISCORD_APPLICATION_ID: string;
  ANTHROPIC_API_KEY: string;
}
