/** Giới hạn độ dài nội dung một tin nhắn Discord. */
export const MESSAGE_LIMIT = 2000;

/** Cắt chuỗi còn tối đa `limit` ký tự (thêm "…"), không chẻ đôi emoji. */
export function truncate(text: string, limit: number = MESSAGE_LIMIT): string {
  if (text.length <= limit) return text;
  let end = limit - 1;
  const last = text.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end--;
  return `${text.slice(0, end)}…`;
}
