import type { LanguageModel } from "ai";
import { randomUUID } from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import { clearChatHistory, getChatHistory } from "../agent/history.js";
import { runAgentTurn } from "../agent/runner.js";
import { AppError } from "../errors.js";
import { requireAuth } from "../middleware/auth.js";
import { chatCapacity, perMinute, type Limits } from "../middleware/limits.js";

const session = z.strictObject({ session_id: z.string().trim().min(1).max(256).default("default") });
const chat = session.extend({
  message: z.string().trim().min(1).max(4000),
  stream: z.boolean().optional(),
  context: z.record(z.string(), z.unknown()).refine(value => JSON.stringify(value).length <= 4096,
    "Context must fit in 4096 characters.").optional(),
});

export function chatRoutes(limits: Limits, overrideModel?: LanguageModel) {
  const router = Router();
  const withCapacity = chatCapacity(limits);
  router.get("/chat/history", requireAuth, async (req, res) => {
    const { session_id } = session.parse(req.query);
    res.json({ session_id, messages: await getChatHistory(req.user.id, session_id) });
  });
  router.delete("/chat/history", requireAuth, async (req, res) => {
    const { session_id } = session.parse(req.query);
    res.json({ session_id, deleted: await clearChatHistory(req.user.id, session_id) });
  });
  router.post("/chat", requireAuth, perMinute(limits.chatUser, true), async (req, res) => {
    const { stream, ...input } = chat.parse(req.body);
    const requestId = randomUUID();
    res.set("X-Request-ID", requestId);
    const controller = new AbortController();
    res.on("close", () => { if (!res.writableFinished) controller.abort(); });
    const streaming = stream ?? req.get("Accept")?.toLowerCase().includes("text/event-stream");
    function send(event: string, data: unknown) {
      if (!res.destroyed) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    }
    try {
      const result = await withCapacity(res, async onUsage => {
        if (res.destroyed) return;
        if (streaming) {
          res.set({
            "Content-Type": "text/event-stream; charset=utf-8",
            "Cache-Control": "no-cache, no-transform",
            "X-Accel-Buffering": "no",
          });
          res.flushHeaders();
        }
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(limits.timeout)]);
        return runAgentTurn(req.user, {
          ...input, overrideModel, signal, requestId, onUsage, maxOutputTokens: limits.output,
          onEvent: streaming ? send : undefined,
        });
      });
      if (res.destroyed) return;
      if (streaming) send("done", result);
      else res.json(result);
    } catch (error) {
      if (!res.headersSent) throw error;
      const problem = error instanceof AppError ? error : new AppError(500, "CHAT_ERROR", "Chat failed.");
      send("error", { code: problem.code, message: problem.message, request_id: requestId });
    } finally {
      if (streaming && res.headersSent && !res.destroyed) res.end();
    }
  });
  return router;
}
