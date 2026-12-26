import { randomUUID } from "node:crypto";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import {
  CallToolResultSchema, isInitializeRequest, isJSONRPCResultResponse,
  type JSONRPCMessage, type RequestId,
} from "@modelcontextprotocol/sdk/types.js";
import type { RequestHandler } from "express";
import { pool } from "../db/connection.js";
import { AppError } from "../errors.js";
import { createUserMcpServer, toolError } from "./server.js";

// The SDK rejects invalid arguments before a registered handler can run. Give
// those plain-text errors the same JSON envelope as failures from commerce.
class TwiggyTransport extends StreamableHTTPServerTransport {
  override send(message: JSONRPCMessage, options?: { relatedRequestId?: RequestId }) {
    if (isJSONRPCResultResponse(message) && message.result.isError === true) {
      const result = CallToolResultSchema.safeParse(message.result);
      const block = result.data?.content[0];
      if (block?.type === "text" && !block.text.startsWith("{")) {
        const error = block.text.includes("place_order") && block.text.includes("confirmation_id")
          ? toolError("INVALID_CONFIRMATION", "A valid order preview is required.")
          : toolError("VALIDATION_ERROR", block.text);
        return super.send({ ...message, result: error }, options);
      }
    }
    return super.send(message, options);
  }
}

type Session = {
  server: ReturnType<typeof createUserMcpServer>;
  transport: StreamableHTTPServerTransport;
  expires: NodeJS.Timeout;
};
const sessions = new Map<string, Session>();

// A rolling restart drops sockets only. Explicit cleanup revokes the local sessions as well.
export async function disconnectMcpTransports(): Promise<void> {
  await Promise.all(Array.from(sessions.values(), ({ server }) => server.close()));
}

export async function closeAllMcpSessions(): Promise<void> {
  const ids = [...sessions.keys()];
  await disconnectMcpTransports();
  if (ids.length) await pool.query("DELETE FROM mcp_sessions WHERE id = ANY($1::text[])", [ids]);
}

const missing = () => new AppError(404, "SESSION_NOT_FOUND", "MCP session not found.");

async function authorizeSession(id: string, userId: string) {
  // Another process can revoke even a cached session. Never update a foreign session.
  const touched = await pool.query(
    "UPDATE mcp_sessions SET last_seen_at = NOW() WHERE id = $1 AND user_id = $2 AND expires_at > NOW()",
    [id, userId],
  );
  if (touched.rowCount) return;
  const foreign = await pool.query("SELECT 1 FROM mcp_sessions WHERE id = $1 AND expires_at > NOW()", [id]);
  if (foreign.rowCount) throw new AppError(403, "SESSION_FORBIDDEN", "MCP session belongs to another user.");
  await sessions.get(id)?.server.close();
  throw missing();
}

export const handleMcpRequest: RequestHandler = async (req, res) => {
  const id = req.get("mcp-session-id");
  if (id !== undefined || req.method !== "POST") {
    if (!id) throw missing();
    await authorizeSession(id, req.user.id);
    const session = sessions.get(id);
    if (session) {
      await session.transport.handleRequest(req, res, req.body);
      return;
    }
    // After a restart the DB still owns this ID. Use a fresh one-shot transport.
  }

  const initializing = !id && isInitializeRequest(req.body);
  const server = createUserMcpServer(req.user);
  const transport = new TwiggyTransport({
    sessionIdGenerator: initializing ? () => randomUUID() : undefined,
    enableJsonResponse: true,
    onsessioninitialized: async (sessionId) => {
      await pool.query(`WITH expired AS (DELETE FROM mcp_sessions WHERE expires_at <= NOW())
        INSERT INTO mcp_sessions (id, user_id, expires_at) VALUES ($1, $2, NOW() + INTERVAL '24 hours')`,
        [sessionId, req.user.id]);
      const expires = setTimeout(() => {
        void server.close().catch(() => console.warn("Could not close expired MCP transport."));
      }, 86_400_000).unref();
      sessions.set(sessionId, { server, transport, expires });
    },
    onsessionclosed: async (sessionId) => {
      // The SDK validates the protocol before invoking this hook on DELETE.
      await pool.query("DELETE FROM mcp_sessions WHERE id = $1 AND user_id = $2", [sessionId ?? id, req.user.id]);
    },
  });
  // The SDK chains this hook on connect and calls it on a valid DELETE.
  transport.onclose = () => {
    if (transport.sessionId) {
      clearTimeout(sessions.get(transport.sessionId)?.expires);
      sessions.delete(transport.sessionId);
    }
  };
  res.once("close", () => {
    // A completed initialization owns a persistent session. A one-shot call,
    // rejected handshake or disconnected client must release its transport.
    if (!transport.sessionId || !res.writableFinished || res.statusCode >= 400) {
      void server.close().catch((error) => console.error("MCP cleanup failed", error));
    }
  });
  try {
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (error) {
    await server.close();
    throw error;
  }
};
