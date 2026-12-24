import { randomUUID } from "node:crypto";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import {
  CallToolResultSchema, isInitializeRequest, isJSONRPCResultResponse,
  type JSONRPCMessage, type RequestId,
} from "@modelcontextprotocol/sdk/types.js";
import type { RequestHandler } from "express";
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
  userId: string;
};
const sessions = new Map<string, Session>();

export async function closeAllMcpSessions(): Promise<void> {
  await Promise.all(Array.from(sessions.values(), ({ server }) => server.close()));
}

export const handleMcpRequest: RequestHandler = async (req, res) => {
  const id = req.get("mcp-session-id");
  if (id !== undefined || req.method !== "POST") {
    const session = id && sessions.get(id);
    if (!session) throw new AppError(404, "SESSION_NOT_FOUND", "MCP session not found.");
    if (session.userId !== req.user.id) {
      throw new AppError(403, "SESSION_FORBIDDEN", "MCP session belongs to another user.");
    }
    await session.transport.handleRequest(req, res, req.body);
    return;
  }

  const initializing = isInitializeRequest(req.body);
  const server = createUserMcpServer(req.user);
  const transport = new TwiggyTransport({
    sessionIdGenerator: initializing ? () => randomUUID() : undefined,
    enableJsonResponse: true,
    onsessioninitialized: (sessionId) => {
      sessions.set(sessionId, { server, transport, userId: req.user.id });
    },
  });
  // The SDK chains this hook on connect and calls it on a valid DELETE.
  transport.onclose = () => {
    if (transport.sessionId) sessions.delete(transport.sessionId);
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
