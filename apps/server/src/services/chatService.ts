import type { ChatMessage } from '@krikbuzz/shared';
import type { QueryExecutor } from '../db/pool.js';

interface ChatMessageRow {
  id: string;
  match_id: string;
  user_id: string;
  user_name: string;
  text: string;
  created_at: Date | string;
}

function toIsoString(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function toChatMessage(row: ChatMessageRow): ChatMessage {
  return {
    id: row.id,
    matchId: row.match_id,
    userId: row.user_id,
    userName: row.user_name,
    text: row.text,
    createdAt: toIsoString(row.created_at),
  };
}

export class ChatService {
  constructor(private readonly pool: QueryExecutor) {}

  async matchExists(matchId: string): Promise<boolean> {
    const result = await this.pool.query<{ id: string }>(`SELECT id FROM matches WHERE id = $1`, [
      matchId,
    ]);
    return result.rows.length > 0;
  }

  async createMessage(
    matchId: string,
    userId: string,
    userName: string,
    text: string,
  ): Promise<ChatMessage> {
    const result = await this.pool.query<ChatMessageRow>(
      `INSERT INTO chat_messages (match_id, user_id, user_name, text)
       VALUES ($1, $2, $3, $4)
       RETURNING id, match_id, user_id, user_name, text, created_at`,
      [matchId, userId, userName, text],
    );
    const row = result.rows[0];
    if (!row) {
      throw new Error('Failed to persist chat message');
    }
    return toChatMessage(row);
  }

  async getRecentMessages(matchId: string, limit: number): Promise<ChatMessage[] | null> {
    const exists = await this.matchExists(matchId);
    if (!exists) {
      return null;
    }

    const result = await this.pool.query<ChatMessageRow>(
      `SELECT id, match_id, user_id, user_name, text, created_at
       FROM (
         SELECT id, match_id, user_id, user_name, text, created_at
         FROM chat_messages
         WHERE match_id = $1
         ORDER BY created_at DESC
         LIMIT $2
       ) recent
       ORDER BY created_at ASC`,
      [matchId, limit],
    );

    return result.rows.map(toChatMessage);
  }
}
