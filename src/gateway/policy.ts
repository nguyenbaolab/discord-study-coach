/** Quy tắc nối lại: backoff, mã đóng, chọn RESUME hay IDENTIFY. Thuần, không I/O. */

/** Alarm watchdog. Phải dưới 70 giây để Durable Object không bị coi là rảnh và bị evict. */
export const WATCHDOG_INTERVAL_MS = 30_000;
/** Chưa READY/RESUMED mà im lặng quá lâu thì coi socket đã chết. */
export const HANDSHAKE_TIMEOUT_MS = 30_000;
/** Cộng thêm vào hai chu kỳ heartbeat trước khi watchdog kết luận timer đã mất. */
export const HEARTBEAT_GRACE_MS = 10_000;
/** Kết nối READY lâu hơn mức này mới được xoá bộ đếm backoff (chống nối lại dồn dập). */
export const STABLE_CONNECTION_MS = 60_000;
export const BACKOFF_BASE_MS = 1_000;
/** Đủ thưa để không chạm giới hạn 1000 lần IDENTIFY mỗi ngày của Discord. */
export const BACKOFF_MAX_MS = 120_000;
/** RESUME hỏng liên tiếp chừng này lần thì bỏ phiên, IDENTIFY lại. */
export const MAX_RESUME_ATTEMPTS = 5;
/** Mã đóng khi mình chủ động ngắt mà vẫn muốn RESUME (1000/1001 sẽ huỷ phiên). */
export const CLOSE_KEEP_SESSION = 4000;
export const CLOSE_DROP_SESSION = 1000;

export interface Session {
  sessionId: string | null;
  resumeUrl: string | null;
  seq: number | null;
}

export const EMPTY_SESSION: Session = { sessionId: null, resumeUrl: null, seq: null };

export type Handshake =
  | { type: "identify" }
  | { type: "resume"; sessionId: string; url: string; seq: number };

export function chooseHandshake({ sessionId, resumeUrl, seq }: Session): Handshake {
  if (sessionId === null || resumeUrl === null || seq === null) return { type: "identify" };
  return { type: "resume", sessionId, url: resumeUrl, seq };
}

export type CloseDecision = "resume" | "identify" | "fatal";

const FATAL_CLOSE_CODES: Record<number, string> = {
  4004: "bot token sai (Authentication failed): đặt lại secret DISCORD_BOT_TOKEN",
  4010: "shard không hợp lệ",
  4011: "bot bắt buộc phải sharding",
  4012: "phiên bản API Gateway không hợp lệ",
  4013: "giá trị intents không hợp lệ",
  4014: "intent chưa được phép: bật Message Content Intent trong Developer Portal",
};

export function classifyCloseCode(code: number): CloseDecision {
  if (code in FATAL_CLOSE_CODES) return "fatal";
  // 4003: chưa xác thực / phiên bị huỷ; 4007: seq sai; 4009: phiên hết hạn.
  if (code === 4003 || code === 4007 || code === 4009) return "identify";
  return "resume";
}

export function describeFatalCode(code: number): string {
  return FATAL_CLOSE_CODES[code] ?? "lỗi không thể nối lại";
}

/** `attempt` bắt đầu từ 1. Nửa cố định, nửa ngẫu nhiên: [cap/2, cap]. */
export function backoffDelayMs(attempt: number, random: () => number): number {
  const exponent = Math.max(0, attempt - 1);
  const cap = Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** exponent);
  return Math.floor(cap / 2 + random() * (cap / 2));
}

export type RetryDelay = "immediate" | "backoff" | { atLeastMs: number };

/**
 * "immediate" chỉ được bỏ qua chờ ở lần đầu; lặp lại thì vẫn backoff.
 * `atLeastMs` dùng khi Discord yêu cầu chờ (429, hết lượt IDENTIFY, invalid session).
 */
export function retryDelayMs(delay: RetryDelay, attempt: number, random: () => number): number {
  if (delay === "immediate") return attempt <= 1 ? 0 : backoffDelayMs(attempt, random);
  if (delay === "backoff") return backoffDelayMs(attempt, random);
  const backoff = attempt <= 1 ? 0 : backoffDelayMs(attempt, random);
  return Math.max(delay.atLeastMs, backoff);
}
