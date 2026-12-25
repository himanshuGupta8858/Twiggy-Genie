import type { RequestHandler, Response } from "express";
import { ipKeyGenerator, rateLimit } from "express-rate-limit";
import { pool } from "../db/connection.js";
import { AppError } from "../errors.js";

function integer(name: string, fallback: number, min = 1, max = 1_000_000_000) {
  const raw = process.env[name];
  if (raw === undefined) return fallback;
  const n = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(n) || n < min || n > max) {
    throw new Error(`Invalid ${name}. Expected an integer from ${min} to ${max}.`);
  }
  return n;
}

export function readLimits() {
  return {
    proxyHops: integer("TRUST_PROXY_HOPS", 0, 0, 10),
    api: integer("API_RPM", 600),
    mcp: integer("MCP_RPM", 600),
    auth: integer("AUTH_RPM", 30),
    eval: integer("EVAL_TOKEN_RPM", 90),
    chatIp: integer("CHAT_IP_RPM", 90),
    chatUser: integer("CHAT_USER_RPM", 15),
    concurrent: integer("CHAT_MAX_CONCURRENT", 6),
    daily: integer("CHAT_DAILY_TURNS", 300, 0),
    dailyTokens: integer("CHAT_DAILY_TOKENS", 3_000_000),
    timeout: integer("CHAT_TIMEOUT_MS", 120_000, 1_000, 180_000),
    output: integer("CHAT_MAX_OUTPUT_TOKENS", 2048, 64, 8192),
  };
}
export type Limits = ReturnType<typeof readLimits>;

export function perMinute(limit: number, account = false): RequestHandler {
  return rateLimit({
    windowMs: 60_000, limit, standardHeaders: "draft-7", legacyHeaders: false,
    keyGenerator: account ? req => req.user.id
      : req => ipKeyGenerator(req.ip ?? req.socket.remoteAddress ?? "unknown"),
    handler: (_req, res) => {
      res.status(429).json({ error: { code: "RATE_LIMITED",
        message: "Too many requests. Please wait a minute and try again." } });
    },
  });
}

function reject(res: Response, seconds: number, code: string, message: string): never {
  res.set("Retry-After", String(seconds));
  throw new AppError(429, code, message);
}

// Reserve before the first model call, including before SSE headers. Failed or
// interrupted turns still consume capacity because requests may already be billable.
export function chatCapacity(limits: Limits) {
  let active = 0;
  return async function withCapacity<T>(res: Response, work: (record: (tokens: number) => void) => Promise<T>) {
    if (active >= limits.concurrent) reject(res, 3, "CHAT_BUSY", "Genie is busy. Try again in a few seconds.");
    active++;
    try {
      const { rows } = await pool.query<{ day: string }>(`
        INSERT INTO chat_daily_usage AS usage (day, turns)
        SELECT (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date, 1 WHERE $1::int > 0
        ON CONFLICT (day) DO UPDATE SET turns = usage.turns + 1
        WHERE usage.turns < $1 AND usage.reported_tokens < $2
        RETURNING day::text`, [limits.daily, limits.dailyTokens]);
      const entry = rows[0];
      if (!entry) {
        const seconds = Math.ceil((86_400_000 - Date.now() % 86_400_000) / 1000);
        reject(res, seconds, "CHAT_DAILY_LIMIT", "Daily chat limit reached. Cart and MCP tools remain available.");
      }
      let tokens = 0;
      try {
        return await work(n => { tokens = n; });
      } finally {
        // An accounting failure must not turn a committed order into a retry.
        if (tokens > 0) await pool.query(
          "UPDATE chat_daily_usage SET reported_tokens = reported_tokens + $1 WHERE day = $2",
          [tokens, entry.day],
        ).catch(() => console.error("Chat usage update failed", res.get("X-Request-ID")));
      }
    } finally {
      active--;
    }
  };
}
