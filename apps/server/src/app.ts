import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { LanguageModel } from "ai";
import cors from "cors";
import express, { type ErrorRequestHandler } from "express";
import { ZodError } from "zod";
import { AppError } from "./errors.js";
import { handleMcpRequest } from "./mcp/transport.js";
import { requireAuth } from "./middleware/auth.js";
import { perMinute, readLimits } from "./middleware/limits.js";
import { authRoutes } from "./routes/auth.js";
import { chatRoutes } from "./routes/chat.js";
import { commerceRoutes } from "./routes/commerce.js";
import { eventRoutes } from "./routes/events.js";
import { contextRoutes } from "./routes/context.js";
import { groupOrderRoutes } from "./routes/groupOrders.js";

export { AppError };

const handleError: ErrorRequestHandler = (error, _req, res, next) => {
  if (res.headersSent) return next(error);
  let problem: AppError;
  if (error instanceof AppError) {
    problem = error;
  } else if (error instanceof ZodError) {
    problem = new AppError(400, "VALIDATION_ERROR", "Invalid request.", error.issues);
  } else if (error?.type === "entity.parse.failed") {
    problem = new AppError(400, "INVALID_JSON", "Malformed JSON body.");
  } else if (error?.type === "entity.too.large") {
    problem = new AppError(413, "PAYLOAD_TOO_LARGE", "Request body is too large.");
  } else {
    console.error("API request failed", res.get("X-Request-ID"));
    problem = new AppError(500, "INTERNAL_ERROR", "Unexpected server error.");
  }
  const { statusCode, code, message, details } = problem;
  res.status(statusCode).json({ error: { code, message, details } });
};

export function createApp(chatModel?: LanguageModel, limits = readLimits()) {
  const app = express();
  app.set("trust proxy", limits.proxyHops);
  app.disable("x-powered-by");
  app.use(cors({
    exposedHeaders: ["Mcp-Session-Id", "Retry-After", "RateLimit", "X-Request-ID"],
    allowedHeaders: ["Content-Type", "Authorization", "mcp-session-id", "Last-Event-ID", "mcp-protocol-version"],
  }));
  const json = express.json({ limit: "64kb" });
  app.use("/mcp", perMinute(limits.mcp));
  app.route("/mcp")
    .post(requireAuth, json, handleMcpRequest)
    .get(requireAuth, handleMcpRequest)
    .delete(requireAuth, handleMcpRequest);
  app.get("/api/health", (_req, res) => res.json({ ok: true }));
  app.use("/api", perMinute(limits.api));
  app.post(["/api/auth/signup", "/api/auth/login"], perMinute(limits.auth));
  app.post("/api/eval/token", perMinute(limits.eval));
  app.post("/api/chat", perMinute(limits.chatIp));
  app.use("/api", json, authRoutes, eventRoutes, chatRoutes(limits, chatModel), commerceRoutes, contextRoutes, groupOrderRoutes);
  const missing = () => { throw new AppError(404, "NOT_FOUND", "Route not found."); };
  app.use(["/api", "/mcp"], missing);
  const web = new URL("../../web/dist/", import.meta.url);
  const index = fileURLToPath(new URL("index.html", web));
  if (existsSync(index)) {
    app.use(express.static(fileURLToPath(web), { index: false, redirect: false }));
    app.get("/{*path}", (_req, res) => res.sendFile(index));
  }
  app.use(missing);
  app.use(handleError);
  return app;
}
