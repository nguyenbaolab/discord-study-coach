// Reset: what counts as "start over", how she answers a confirmation, and the fixed replies.
// Pure functions, no model call.
import { foldVietnamese, words } from "../db/text";

/** A message longer than this is a discussion, not a command. */
const MAX_COMMAND_TOKENS = 12;

export type ResetIntent =
  /** An explicit command. Reset right away. */
  | "clear"
  /** Might be a reset. Ask once before doing it. */
  | "ambiguous"
  | "none";

// Cues are diacritic-free word sequences. Longest first, so "lam lai tu dau" wins over "lam lai".
const CLEAR_CUES: readonly (readonly string[])[] = [
  ["bat", "dau", "lai", "tu", "dau"],
  ["lam", "lai", "tu", "dau"],
  ["lam", "lai", "tat", "ca"],
  ["lam", "lai", "moi", "thu"],
  ["lam", "lai", "het"],
  ["bat", "dau", "lai"],
  ["start", "over"],
  ["start", "again"],
  ["start", "fresh"],
  ["begin", "again"],
  ["from", "scratch"],
  ["clean", "slate"],
  ["restart"],
  ["reset"],
];

// A bare "lam lai" does not say what to redo, and "xoa het" may not mean the task list.
const SOFT_CUES: readonly (readonly string[])[] = [
  ["xoa", "so"],
  ["xoa", "het"],
  ["xoa", "sach"],
  ["lam", "lai"],
];

// Words that may sit around a cue without changing what it asks for.
const FILLER = new Set([
  // Vietnamese
  "hay", "ok", "oke", "okay", "gio", "bay", "nay", "minh", "toi", "em", "tao", "muon",
  "can", "phai", "cho", "xin", "giup", "di", "nhe", "nha", "a", "ah", "oi", "luon", "ngay",
  "vay", "thi", "la", "nhi", "nua", "het", "tat", "ca", "moi", "thu", "tu", "dau", "chac",
  "viec", "cac", "cu", "danh", "sach", "bang", "lai", "va", "roi", "u", "um", "uh",
  // English
  "please", "pls", "plz", "just", "now", "let", "s", "lets", "i", "want", "to", "wanna", "need",
  "can", "we", "you", "could", "would", "like", "do", "it", "the", "my", "all", "everything",
  "tasks", "task", "again", "over", "fresh", "and", "then", "go", "ahead", "so", "start",
]);

// Negations and withdrawals, read on the NFC lowercase text: "đừng" (don't) and "đúng" (right)
// are the same word once diacritics are removed, so this list must keep them. Any of these
// in a message means it is never a reset ("thôi reset", "never mind, reset", "don't reset"),
// and in an answer to "reset?" it means no.
const NEGATORS = new Set([
  "không", "khong", "ko", "k", "chưa", "chua", "đừng", "thôi", "thoi", "hủy", "huỷ", "huy",
  "giữ", "giu", "dont", "don", "not", "never", "no", "nope", "nah", "cancel", "stop",
]);

function indexOfSequence(tokens: readonly string[], sequence: readonly string[]): number {
  for (let start = 0; start + sequence.length <= tokens.length; start++) {
    if (sequence.every((word, offset) => tokens[start + offset] === word)) return start;
  }
  return -1;
}

/** Tokens left after removing the first cue found; null if none of the cues is present. */
function withoutCue(
  tokens: readonly string[],
  cues: readonly (readonly string[])[],
): string[] | null {
  for (const cue of cues) {
    const at = indexOfSequence(tokens, cue);
    if (at !== -1) return [...tokens.slice(0, at), ...tokens.slice(at + cue.length)];
  }
  return null;
}

/**
 * Does this message ask to reset? "reset", "bắt đầu lại", "làm lại từ đầu", "start over"
 * (with or without diacritics, with ordinary filler words) reset at once. A cue mixed with
 * other content ("reset bài tập"), a question, or a bare "làm lại" is ambiguous.
 * Negations and long messages are never a reset.
 */
export function classifyReset(text: string): ResetIntent {
  const lowered = text.normalize("NFC").toLowerCase();
  if (words(lowered).some((word) => NEGATORS.has(word))) return "none";
  const tokens = words(foldVietnamese(text));
  if (tokens.length === 0 || tokens.length > MAX_COMMAND_TOKENS) return "none";

  const restOfClear = withoutCue(tokens, CLEAR_CUES);
  if (restOfClear !== null) {
    const plain = restOfClear.every((word) => FILLER.has(word));
    return plain && !text.includes("?") ? "clear" : "ambiguous";
  }
  const restOfSoft = withoutCue(tokens, SOFT_CUES);
  if (restOfSoft !== null && restOfSoft.every((word) => FILLER.has(word))) return "ambiguous";
  return "none";
}

export type ResetAnswer = "yes" | "no" | "other";

const YES = new Set([
  "ừ", "ừm", "ừa", "ờ", "uh", "um", "u", "vâng", "dạ", "có", "co", "ok", "okay", "oke", "okie",
  "yes", "yep", "yeah", "y", "sure", "confirm", "đồng", "dong", "ý", "xác", "xac", "nhận",
  "nhan", "chắc", "chac", "chắn", "chan", "được", "duoc", "đúng", "rồi", "roi",
]);
// Words that may follow a yes but do not make a message one.
const YES_TAIL = new Set([
  "reset", "làm", "lam", "đi", "di", "nhé", "nha", "luôn", "luon", "please", "pls", "do", "it",
  "go", "ahead", "bạn", "ban",
]);
const MAX_ANSWER_TOKENS = 6;

/** Her reply to "reset?": yes, no, or something else (a new message). */
export function classifyAnswer(text: string): ResetAnswer {
  const tokens = words(text.normalize("NFC").toLowerCase());
  if (tokens.length === 0 || tokens.length > MAX_ANSWER_TOKENS) return "other";
  if (tokens.some((word) => NEGATORS.has(word))) return "no";
  const known = tokens.every((word) => YES.has(word) || YES_TAIL.has(word));
  return known && tokens.some((word) => YES.has(word)) ? "yes" : "other";
}

/** After a reset she reports her tasks again. While paused the bot does not push for them. */
export function renderResetDone(count: number, paused: boolean): string {
  const ask = paused ? "Có việc mới thì báo." : "Hôm nay có việc gì?";
  if (count === 0) return `Không có việc nào đang mở. ${ask}`;
  return `Đã xoá sổ ${count} việc cũ. ${ask}`;
}

export function renderResetConfirm(count: number): string {
  return `Xoá sổ ${count} việc đang mở và làm lại từ đầu? Việc đã xong giữ nguyên. Trả lời "ừ" để xác nhận.`;
}

export const RESET_DECLINED = "Giữ nguyên. Các việc vẫn đang mở.";

/** Reset hit an error part-way. Running it again is safe. */
export const RESET_FAILED = "Reset chưa chạy trọn. Nhắn reset lần nữa.";
