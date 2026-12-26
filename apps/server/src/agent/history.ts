import { randomUUID } from "node:crypto";
import { pool } from "../db/connection.js";
import type { ToolTraceEntry } from "./mcpTools.js";

export type ChatMessage = {
  id: string;
  role: "user" | "assistant";
  content: string;
  tool_calls: ToolTraceEntry[] | null;
  created_at: Date;
};

export async function getChatHistory(userId: string, session: string, limit?: number) {
  const { rows } = await pool.query<ChatMessage>(
    `SELECT id, role, content, tool_calls, created_at FROM chat_messages
     WHERE user_id = $1 AND session_id = $2 ORDER BY created_at DESC, id DESC LIMIT $3`,
    [userId, session, limit ?? null],
  );
  return rows.reverse();
}

// Keep the model window bounded. Older requests still carry restrictions, but
// retrieving their assistant replies and catalog traces would be expensive.
export async function getAgentHistory(userId: string, session: string) {
  const history = await getChatHistory(userId, session, 20);
  if (history.length < 20) return { history, requests: history };
  const { rows } = await pool.query<Pick<ChatMessage, "role" | "content">>(
    "SELECT role, content FROM chat_messages WHERE user_id = $1 AND session_id = $2 AND role = 'user' ORDER BY created_at, id",
    [userId, session],
  );
  return { history, requests: rows };
}

export async function clearChatHistory(userId: string, session: string) {
  const result = await pool.query(
    "DELETE FROM chat_messages WHERE user_id = $1 AND session_id = $2", [userId, session],
  );
  return result.rowCount;
}

// A destination belongs to this checkout only. An assistant reply, a preview
// from another chat, or an edited/rebuilt cart cannot supply the address.
export async function activeDestination(userId: string, history: ChatMessage[]) {
  const preview = history.flatMap(m => m.tool_calls ?? []).findLast(c => !c.isError && c.name === "preview_order");
  if (!preview?.args.delivery_address || typeof preview.result.confirmation_id !== "string") return;
  const { rows } = await pool.query<{ delivery_address: string; restaurant_id: string }>(
    `SELECT p.delivery_address, p.restaurant_id FROM carts c
     JOIN order_confirmations p ON p.id = c.current_confirmation_id AND p.user_id = c.user_id
     WHERE c.user_id = $1 AND p.id = $2 AND p.used_at IS NULL AND p.expires_at > clock_timestamp()`,
    [userId, preview.result.confirmation_id],
  );
  return rows[0];
}

export async function saveTurn(
  userId: string, session: string, message: string, reply: string, calls: ToolTraceEntry[],
) {
  // Insert the pair atomically, with distinct timestamps for deterministic chronological reads.
  await pool.query(
    `INSERT INTO chat_messages (id, user_id, session_id, role, content, tool_calls, created_at) VALUES
       ($1,$2,$3,'user',$4,NULL,statement_timestamp()),
       ($5,$2,$3,'assistant',$6,$7,statement_timestamp() + INTERVAL '1 microsecond')`,
    [randomUUID(), userId, session, message, randomUUID(), reply, JSON.stringify(calls)],
  );
}
