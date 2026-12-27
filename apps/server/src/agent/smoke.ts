import { randomBytes } from "node:crypto";
import { pool } from "../db/connection.js";
import { ensureSchema } from "../db/migrate.js";
import { seedDatabase } from "../db/seed.js";
import { AppError } from "../errors.js";
import { createEvalToken } from "../services/auth.js";
import { stopAllTimers } from "../services/orderSimulator.js";
import { lastPreview } from "./approval.js";
import { runAgentTurn } from "./runner.js";

const message = "order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian";
const schema = `twiggy_smoke_${randomBytes(12).toString("hex")}`;
process.env.PGOPTIONS = `-c search_path=${schema}`;
process.env.AUTH_SECRET = randomBytes(32).toString("base64url");
let created = false;
const started = performance.now();

try {
  await pool.query(`CREATE SCHEMA ${schema}`);
  created = true;
  if ((await pool.query("SELECT current_schema() AS name")).rows[0].name !== schema) {
    throw new AppError(500, "SCHEMA_ERROR", "Could not isolate the smoke test.");
  }
  await ensureSchema();
  await seedDatabase();
  const { profile } = await createEvalToken({
    city: "Bengaluru", diet: "veg", allergens: ["peanut"], budget: 300,
  });
  console.log("Vertex", process.env.GOOGLE_VERTEX_PROJECT || "voicejanseva",
    process.env.GOOGLE_VERTEX_LOCATION || "us", process.env.LLM_MODEL || "gemini-3.5-flash");
  console.log("Prompt", message);
  let modelText = "";
  const result = await runAgentTurn(profile, {
    message, signal: AbortSignal.timeout(180_000),
    onModelText: text => { modelText += text; },
    onEvent(name, data) {
      if (name === "tool_call") console.log(name, JSON.stringify(data));
      if (name === "tool_result") {
        const { result: payload, ...trace } = data;
        const { total_matches, total, estimated_eta_minutes, items } = payload as Record<string, unknown>;
        console.log(name, JSON.stringify({ ...trace, total_matches, total, estimated_eta_minutes, items }));
      }
    },
  });
  console.log("Gemini response", modelText);
  if (modelText !== result.reply) console.log("Final Genie reply", result.reply);
  console.log("Usage", JSON.stringify(result.usage));
  console.log("Latency (ms)", result.latency_ms);
  const preview = lastPreview(result.tool_calls);
  // Gemini may return only a tool call. The server renders the verified preview.
  if (!result.usage.totalTokens || !result.reply.trim() || !preview || preview.total >= 300 || preview.estimated_eta_minutes > 30 || !preview.items.length ||
      preview.items.some(i => i.veg_type !== "veg" || i.allergens.includes("peanut") || i.spice_level < 4) ||
      result.order || preview.delivery_address !== profile.address) {
    throw new AppError(500, "SMOKE_FAILED", "No matching safe, unplaced preview.");
  }
  console.log("Verified a spicy vegetarian, peanut-free preview under ₹300 within 30 minutes. No order placed.");
} catch (error) {
  const failure = error instanceof AppError
    ? { code: error.code, message: error.message, details: error.details }
    : { code: "SMOKE_ERROR", message: "Smoke test could not complete." };
  console.error(JSON.stringify({ ...failure, elapsed_ms: Math.round(performance.now() - started) }));
  process.exitCode = 1;
} finally {
  stopAllTimers();
  try {
    if (created) await pool.query(`DROP SCHEMA ${schema} CASCADE`);
  } finally {
    await pool.end();
  }
}
