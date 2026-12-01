// Gửi tin của bot và ghi lại, để lần gọi AI sau biết bot đã nói gì.
import { saveMessage } from "../db/messages";
import type { DiscordMessage } from "../discord/rest";
import { errorText, type Runtime } from "./runtime";

/** Thời điểm Discord gửi kèm tin; không đọc được thì dùng `fallback`. */
export function parseDiscordTime(timestamp: string | undefined, fallback: Date): Date {
  const at = new Date(timestamp ?? "");
  return Number.isNaN(at.getTime()) ? fallback : at;
}

/**
 * Gửi tin (không ping ai) rồi lưu vào `messages`. Chỉ ném lỗi khi GỬI thất bại:
 * lưu lỗi thì chỉ log, để người gọi không gửi lại tin đã tới nơi.
 */
export async function sendAndRecord(
  { env, rest, now }: Runtime,
  channelId: string,
  content: string,
): Promise<DiscordMessage> {
  const sent = await rest.sendMessage(channelId, content);
  try {
    await saveMessage(env.DB, {
      id: sent.id,
      channelId,
      authorId: sent.author.id,
      isBot: true,
      content: sent.content,
      createdAt: parseDiscordTime(sent.timestamp, now),
    });
  } catch (error) {
    console.error("[outbox] không lưu được tin đã gửi:", errorText(error));
  }
  return sent;
}
