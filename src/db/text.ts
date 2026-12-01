/** Đổi đ/Đ thành d. Phải khớp với trigger đánh chỉ mục trong migrations. */
export function replaceDStroke(text: string): string {
  return text.replace(/[đĐ]/g, "d");
}

/** Chữ thường, bỏ dấu tiếng Việt: "Đọc Bài" -> "doc bai". */
export function foldVietnamese(text: string): string {
  return replaceDStroke(text.normalize("NFD").replace(/\p{M}/gu, "")).toLowerCase();
}

/** Tách thành các từ gồm chữ và số; bỏ mọi ký hiệu, dấu câu. */
export function words(text: string): string[] {
  return text.match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
}
