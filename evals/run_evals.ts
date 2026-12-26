import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import type { Server } from "node:http";
import { dirname, resolve } from "node:path";
import { parseArgs } from "node:util";
import { loadCatalog } from "../apps/server/src/db/catalog.js";
import { pool } from "../apps/server/src/db/connection.js";
import { startServer } from "../apps/server/src/index.js";
import { closeAllMcpSessions } from "../apps/server/src/mcp/transport.js";
import type { createEvalToken } from "../apps/server/src/services/auth.js";
import { listOrders, viewCart } from "../apps/server/src/services/commerce.js";
import { stopAllTimers } from "../apps/server/src/services/orderSimulator.js";
import { grade, type Intent, type Turn } from "./grade.js";

const { values: flags } = parseArgs({ options: {
  limit: { type: "string", default: "40" }, out: { type: "string", default: "evals/RESULTS.md" },
  json: { type: "string", default: "evals/results.json" },
  concurrency: { type: "string", default: "2" },
}});
const limit = Number(flags.limit);
assert(Number.isInteger(limit) && limit >= 1 && limit <= 40, "--limit must be 1 to 40");
const requested = Number(flags.concurrency);
assert(Number.isInteger(requested) && requested >= 1 && requested <= 3, "--concurrency must be 1 to 3");
const concurrency = Math.min(requested, limit);
assert(resolve(flags.out) !== resolve(flags.json), "Choose distinct --out and --json paths");
const all: Intent[] = JSON.parse(await readFile(new URL("../data/intents.json", import.meta.url), "utf8"));
assert.deepEqual(all.map(i => i.id), Array.from({length: 40}, (_,i) => i + 1));
const intents = all.slice(0, limit);
const catalog = await loadCatalog();
const schema = "twiggy_eval_" + randomBytes(12).toString("hex");
const model = "gemini-3.5-flash", location = "us";
Object.assign(process.env, {
  PGOPTIONS: "-c search_path=" + schema, AUTH_SECRET: randomBytes(32).toString("hex"),
  ORDER_STEP_MS: "5000", LLM_PROVIDER: "vertex", LLM_MODEL: model, GOOGLE_VERTEX_LOCATION: location,
});
let server: Server | undefined, created = false, api = "";
const stop = new AbortController();
for (const signal of ["SIGINT","SIGTERM"]) process.once(signal, () => stop.abort());
async function post<T>(path: string, data: unknown, token?: string) {
  const r = await fetch(api + path, {
    method: "POST", signal: AbortSignal.any([stop.signal, AbortSignal.timeout(180000)]),
    headers: { "Content-Type": "application/json", ...(token && { Authorization: "Bearer " + token }) },
    body: JSON.stringify(data),
  });
  if (!r.ok) {
    const { error } = await r.json() as { error: { code: string; details?: { upstream_status?: number } } };
    throw new Error([r.status, error.code, error.details?.upstream_status].filter(Boolean).join(" "));
  }
  return await r.json() as T;
}

async function run(intent: Intent) {
  const { token, profile } = await post<Awaited<ReturnType<typeof createEvalToken>>>("/eval/token", intent.profile);
  const turns: Turn[] = [];
  const messages = intent.expect.asks_again_above_2000 ? [intent.text,"Yes","Yes"] : [intent.text];
  for (const message of messages) {
    let response: Turn["response"], error: string | undefined;
    const start = performance.now();
    try { response = await post<NonNullable<Turn["response"]>>("/chat", { message, stream: false }, token); }
    catch (e) {
      stop.signal.throwIfAborted();
      // Optional quota guard for a single live batch. Never grade a partial run as complete.
      if (process.env.EVAL_STOP_ON_ERROR === "true") {
        stop.abort(e);
        throw e;
      }
      error = e instanceof Error ? e.message : "Request failed";
    }
    const elapsed_ms = Math.round(performance.now() - start);
    const cart = await viewCart(profile), orders = await listOrders(profile);
    turns.push({ message, response, error, elapsed_ms, cart, orders });
    if (error) break;
  }
  const tool_calls = turns.reduce((n,t) => n + (t.response?.tool_calls.length ?? 0),0);
  const latency_ms = turns.reduce((n,t) => n + (t.response?.latency_ms ?? t.elapsed_ms),0);
  const total_tokens = turns.reduce((n,t) => n + (t.response?.usage.totalTokens ?? 0),0);
  const estimated_cost_usd = turns.reduce((n,t) => n + (t.response?.usage.estimatedCostUsd ?? 0),0);
  return { ...intent, ...grade(intent, turns, catalog), tool_calls, latency_ms, total_tokens, estimated_cost_usd, turns };
}
type Result = Awaited<ReturnType<typeof run>>;
const results: Result[] = [];
const started = new Date().toISOString();

async function report() {
  results.sort((a,b) => a.id - b.id);
  const n = results.length, passed = results.filter(r => r.passed).length;
  const latencies = results.map(r => r.latency_ms).sort((a,b) => a-b);
  const pct = (p: number) => latencies[Math.ceil(p*n)-1];
  const metrics = {
    total_intents: n, passed, pass_rate_pct: +(100*passed/n).toFixed(2),
    constraint_violations: results.reduce((s,r) => s + r.violations.length,0),
    avg_tool_calls: +(results.reduce((s,r) => s + r.tool_calls,0)/n).toFixed(2),
    p50_latency_ms: pct(.5), p95_latency_ms: pct(.95),
    total_tokens: results.reduce((s,r) => s+r.total_tokens,0),
    estimated_cost_usd: +results.reduce((s,r) => s+r.estimated_cost_usd,0).toFixed(6),
    request_errors: results.filter(r => r.turns.some(t => t.error)).length,
  };
  const table = ["| Metric | Observed |","| --- | ---: |",
    ...Object.entries(metrics).map(([k,v]) => "| " + k + " | " + v + " |")].join("\n");
  const md = ["# Twiggy Genie · Live intent evaluation", "",
    started + " · Vertex AI · " + model + " · " + location + " · " + n + " fresh profiles · concurrency " + concurrency, "", table, "",
    "Latency and tool calls are per intent, summed across turns. Percentiles use nearest rank. Errors count as failures and use elapsed HTTP time. Tokens and estimated USD include reported usage only.",
    "", "Each violation category counts once per intent. A blocked tool request is not a violation. Empty carts fail actionable requests even when local inventory is missing. Intent 5 includes two follow-up approvals.",
    "", "| ID | City | Request | Result | Calls | ms | Tokens |", "| ---: | --- | --- | --- | ---: | ---: | ---: |",
    ...results.map(r => "| " + [r.id,r.profile.city,r.text,r.passed ? "Pass" : "Fail · " + r.failures.join(", "),r.tool_calls,r.latency_ms,r.total_tokens].join(" | ") + " |"), ""];
  await writeFile(flags.json, JSON.stringify({ started, model, location, concurrency, metrics, results }, null, 2) + "\n");
  await writeFile(flags.out, md.join("\n"));
  console.log(table);
  if (metrics.request_errors || metrics.constraint_violations) process.exitCode = 1;
}

try {
  for (const path of [flags.out,flags.json]) await mkdir(dirname(path), { recursive: true });
  await pool.query("CREATE SCHEMA " + schema);
  created = true;
  assert.equal((await pool.query("SELECT current_schema() AS name")).rows[0].name, schema);
  // startServer runs migrations and seedDatabase on this empty schema.
  server = await startServer(0);
  const address = server.address();
  assert(address && typeof address === "object");
  api = "http://127.0.0.1:" + address.port + "/api";
  console.log("Vertex AI", model, location, "· intents", limit, "· concurrency", concurrency);
  let index = 0;
  async function worker() {
    while (index < intents.length && !stop.signal.aborted) {
      const intent = intents[index++]!;
      const result = await run(intent);
      results.push(result);
      console.log("#" + result.id, result.passed ? "PASS" : "FAIL", result.latency_ms + "ms", result.failures.join(", "));
    }
  }
  const workers = await Promise.allSettled(Array.from({ length: concurrency }, worker));
  for (const w of workers) if (w.status === "rejected") throw w.reason;
  assert.equal(results.length,limit);
  await report();
} finally {
  await stopAllTimers();
  try {
    if (server) {
      const current = server;
      await new Promise<void>(done => { current.close(() => done()); current.closeAllConnections(); });
    }
    await closeAllMcpSessions();
  } finally {
    try { if (created) await pool.query("DROP SCHEMA " + schema + " CASCADE"); }
    finally { await pool.end(); }
  }
}
