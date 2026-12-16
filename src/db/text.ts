/** Đổi đ/Đ thành d. Phải khớp với trigger đánh chỉ mục trong migrations. */
export function replaceDStroke(text: string): string {
  return text.replace(/[đĐ]/g, "d");
}

/** Chữ thường, bỏ dấu tiếng Việt: "Đọc Bài" -> "doc bai". */
export function foldVietnamese(text: string): string {
  return replaceDStroke(text.normalize("NFD").replace(/\p{M}/gu, "")).toLowerCase();
}

/** "xong vẽ" and "đã xong vẽ" search for the task, not the word xong. */
export function withoutDonePrefix(query: string): string {
  const stripped = query.replace(/^(?:đã\s+)?xong\s+/i, "").trim();
  return stripped.length > 0 ? stripped : query;
}

/** Tách thành các từ gồm chữ và số; bỏ mọi ký hiệu, dấu câu. */
export function words(text: string): string[] {
  return text.match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
}
