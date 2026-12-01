// Đồ dùng chung của một lượt chạy (cron, tin nhắn, slash command).
import type { ClientDeps } from "../ai/client";
import { createDiscordRest, type DiscordRest } from "../discord/rest";
import type { Env } from "../env";

/** Chỗ cắm I/O để test; không truyền thì dùng Discord và Claude thật. */
export interface AppDeps {
  now?: () => Date;
  rest?: DiscordRest;
  ai?: ClientDeps;
}

export interface Runtime {
  env: Env;
  rest: DiscordRest;
  ai: ClientDeps;
  /** Mốc thời gian chung của cả lượt. */
  now: Date;
}

export function createRuntime(env: Env, deps: AppDeps = {}): Runtime {
  return {
    env,
    rest: deps.rest ?? createDiscordRest(env),
    ai: deps.ai ?? {},
    now: deps.now?.() ?? new Date(),
  };
}

/** Chỉ lấy thông điệp lỗi để log; không in object request hay header. */
export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
