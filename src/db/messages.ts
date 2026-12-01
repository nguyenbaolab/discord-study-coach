import { assertLimit, toUtcIso } from "./values";

export interface StoredMessage {
  /** Discord message id. */
  id: string;
  channelId: string;
  authorId: string;
  isBot: boolean;
  content: string;
  createdAt: string;
}

export type NewMessage = Omit<StoredMessage, "createdAt"> & { createdAt: string | Date };

interface MessageRow {
  id: string;
  channel_id: string;
  author_id: string;
  is_bot: number;
  content: string;
  created_at: string;
}

function toMessage(row: MessageRow): StoredMessage {
  return {
    id: row.id,
    channelId: row.channel_id,
    authorId: row.author_id,
    isBot: row.is_bot === 1,
    content: row.content,
    createdAt: row.created_at,
  };
}

/**
 * Ghi tin nhắn. Trả false nếu id đã có (Gateway resume có thể gửi lại sự kiện),
 * khi đó không ghi đè.
 */
export async function saveMessage(db: D1Database, message: NewMessage): Promise<boolean> {
  const row = await db
    .prepare(
      `INSERT INTO messages (id, channel_id, author_id, is_bot, content, created_at)
       VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO NOTHING RETURNING id`,
    )
    .bind(
      message.id,
      message.channelId,
      message.authorId,
      message.isBot ? 1 : 0,
      message.content,
      toUtcIso(message.createdAt),
    )
    .first();
  return row !== null;
}

/** N tin gần nhất (mặc định 20), trả theo thứ tự cũ -> mới. */
export async function getRecentMessages(
  db: D1Database,
  options: { limit?: number; channelId?: string } = {},
): Promise<StoredMessage[]> {
  const limit = assertLimit(options.limit ?? 20);
  // Cùng mốc thời gian thì so snowflake như số: dài hơn là lớn hơn.
  const newestFirst = "ORDER BY created_at DESC, length(id) DESC, id DESC LIMIT ?";
  const statement =
    options.channelId === undefined
      ? db.prepare(`SELECT * FROM messages ${newestFirst}`).bind(limit)
      : db
          .prepare(`SELECT * FROM messages WHERE channel_id = ? ${newestFirst}`)
          .bind(options.channelId, limit);
  const { results } = await statement.all<MessageRow>();
  return results.map(toMessage).reverse();
}
