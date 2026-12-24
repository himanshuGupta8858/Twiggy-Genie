import type { LanguageModel } from "ai";
import { Router } from "express";
import { z } from "zod";
import { clearChatHistory, getChatHistory } from "../agent/history.js";
import { runAgentTurn } from "../agent/runner.js";
import { AppError } from "../errors.js";
import { requireAuth } from "../middleware/auth.js";

const session = z.strictObject({ session_id: z.string().trim().min(1).default("default") });
const chat = session.extend({
  message: z.string().trim().min(1),
  stream: z.boolean().optional(),
  context: z.record(z.string(), z.unknown()).optional(),
});

export function chatRoutes(overrideModel?: LanguageModel) {
  const router = Router();
  router.get("/chat/history", requireAuth, async (req, res) => {
    const { session_id } = session.parse(req.query);
    res.json({ session_id, messages: await getChatHistory(req.user.id, session_id) });
  });
  router.delete("/chat/history", requireAuth, async (req, res) => {
    const { session_id } = session.parse(req.query);
    res.json({ session_id, deleted: await clearChatHistory(req.user.id, session_id) });
  });
  router.post("/chat", requireAuth, async (req, res) => {
    const { stream, ...input } = chat.parse(req.body);
    const controller = new AbortController();
    res.on("close", () => { if (!res.writableFinished) controller.abort(); });
    const options = { ...input, overrideModel, signal: controller.signal };
    if (!(stream ?? req.get("Accept")?.toLowerCase().includes("text/event-stream"))) {
      res.json(await runAgentTurn(req.user, options));
      return;
    }

    res.set({
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      "X-Accel-Buffering": "no",
    });
    res.flushHeaders();
    function send(event: string, data: unknown) {
      if (!res.destroyed) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    }
    try {
      const result = await runAgentTurn(req.user, { ...options, onEvent: send });
      send("done", result);
    } catch (error) {
      const problem = error instanceof AppError ? error : new AppError(500, "CHAT_ERROR", "Chat failed.");
      send("error", { code: problem.code, message: problem.message });
    } finally {
      res.end();
    }
  });
  return router;
}
