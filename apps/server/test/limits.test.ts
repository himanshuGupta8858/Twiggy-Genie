import assert from "node:assert/strict";
import { once } from "node:events";
import { afterEach, beforeEach, test } from "node:test";
import type { Server } from "node:http";
import { APICallError, RetryError } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { modelFailure } from "../src/agent/runner.js";
import { createApp } from "../src/app.js";
import { pool } from "../src/db/connection.js";
import { readLimits, type Limits } from "../src/middleware/limits.js";
import { createEvalToken } from "../src/services/auth.js";
import { mock } from "./mockModel.js";
import "./testServer.js";

const servers: Server[] = [];
const profile = { city: "Bengaluru", diet: "veg" };
const token = async () => (await createEvalToken(profile)).token;
beforeEach(async () => { await pool.query("DELETE FROM chat_daily_usage"); });
afterEach(async () => {
  for (const server of servers.splice(0)) {
    await new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); });
  }
});

async function app(settings: Partial<Limits>, model = mock("OK")) {
  const server = createApp(model, { ...readLimits(), ...settings }).listen(0, "127.0.0.1");
  servers.push(server);
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const base = "http://127.0.0.1:" + address.port;
  const post = (path: string, body: object, bearer?: string, ip = "192.0.2.1") => fetch(base + path, {
    method: "POST", body: JSON.stringify(body), signal: AbortSignal.timeout(10_000),
    headers: { "Content-Type": "application/json", "X-Forwarded-For": ip,
      ...(bearer && { Authorization: "Bearer " + bearer }) },
  });
  const chat = (key: string, stream = false) => post("/api/chat", { message: "Hi", stream }, key);
  return { base, post, chat };
}
async function limited(r: Response, code = "RATE_LIMITED") {
  assert.equal(r.status, 429);
  assert.ok(Number(r.headers.get("retry-after")) > 0);
  assert.equal((await r.json() as { error: { code: string } }).error.code, code);
}
async function totals() {
  const { rows } = await pool.query("SELECT turns, reported_tokens::int AS tokens FROM chat_daily_usage");
  return rows[0];
}

test("eval token limits ignore client-supplied proxy headers by default and leave health available", async () => {
  const { post, base } = await app({ proxyHops: 0, eval: 1, auth: 1 });
  assert.equal((await post("/api/eval/token", profile)).status, 200);
  await limited(await post("/api/eval/token", profile, undefined, "192.0.2.2"));
  assert.equal((await post("/api/auth/login", {})).status, 400);
  await limited(await post("/api/auth/signup", {}));
  assert.equal((await fetch(base + "/api/health")).status, 200);
  const trusted = await app({ proxyHops: 1, eval: 1 });
  assert.equal((await trusted.post("/api/eval/token", profile)).status, 200);
  assert.equal((await trusted.post("/api/eval/token", profile, undefined, "192.0.2.2")).status, 200);
});

test("API, MCP and free health endpoint use independent quotas", async () => {
  const { post, base } = await app({ api: 1, mcp: 1 });
  assert.equal((await post("/api/eval/token", profile)).status, 200);
  await limited(await post("/api/eval/token", profile));
  assert.equal((await post("/mcp", {})).status, 401);
  await limited(await post("/mcp", {}));
  assert.equal((await fetch(base + "/api/health")).status, 200);
});

test("chat checks both account and IP before opening a stream or calling the provider", async () => {
  const model = mock("A", "B");
  const { chat } = await app({ chatUser: 1, chatIp: 3, output: 512 }, model);
  const a = await token(), b = await token();
  assert.equal((await chat(a)).status, 200);
  await limited(await chat(a, true));
  assert.equal((await chat(b, true)).status, 200);
  await limited(await chat(await token()));
  assert.equal(model.doStreamCalls.length, 2);
  assert.equal(model.doStreamCalls[0]!.maxOutputTokens, 512);
});

test("invalid input and unauthenticated calls do not spend the shared daily allowance", async () => {
  const { post, chat } = await app({ daily: 0 });
  const a = await token();
  assert.equal((await post("/api/chat", { message: "Hi" })).status, 401);
  assert.equal((await post("/api/chat", { message: "x".repeat(4001) }, a)).status, 400);
  assert.equal((await post("/api/chat", { message: "Hi", context: { extra: "x".repeat(4097) } }, a)).status, 400);
  await limited(await chat(a, true), "CHAT_DAILY_LIMIT");
  assert.equal(await totals(), undefined);
  assert.equal((await post("/api/eval/token", profile)).status, 200);
});

test("two app instances racing for one daily slot cannot overrun it, even with new accounts", async () => {
  const a = await app({ daily: 1 }), b = await app({ daily: 1 });
  const keys = await Promise.all([token(), token()]);
  const replies = await Promise.all([a.chat(keys[0]!), b.chat(keys[1]!, true)]);
  assert.deepEqual(replies.map(r => r.status).sort(), [200, 429]);
  await limited(replies.find(r => r.status === 429)!, "CHAT_DAILY_LIMIT");
  const fresh = await app({ daily: 1 });
  await limited(await fresh.chat(await token()), "CHAT_DAILY_LIMIT");
  assert.equal((await totals()).turns, 1);
});

test("reported token threshold closes admission and previous UTC dates do not block today", async () => {
  await pool.query("INSERT INTO chat_daily_usage(day,turns,reported_tokens) VALUES ('2000-01-01',500,50000)");
  const { chat } = await app({ dailyTokens: 13 });
  const key = await token();
  const stream = await chat(key, true);
  assert.equal(stream.status, 200);
  assert.match(await stream.text(), /event: done/);
  const count = async () => (await pool.query("SELECT reported_tokens::int AS n FROM chat_daily_usage WHERE day > '2000-01-01'")).rows[0].n;
  assert.equal(await count(), 13);
  await limited(await chat(key), "CHAT_DAILY_LIMIT");
});

test("busy requests consume no slot and provider errors release concurrency without exposing input", async t => {
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const logged: string[] = [];
  t.mock.method(console, "warn", (line: string) => logged.push(line));
  const model = new MockLanguageModelV4({ doStream: async () => {
    entered.resolve();
    await release.promise;
    throw new Error("private provider detail");
  } });
  const { chat } = await app({ concurrent: 1 }, model);
  const key = await token();
  const first = chat(key);
  try {
    await Promise.race([entered.promise, first.then(() => assert.fail("Model did not start"))]);
    await limited(await chat(key), "CHAT_BUSY");
  } finally { release.resolve(); }
  const failed = await first;
  assert.equal(failed.status, 502);
  const id = failed.headers.get("x-request-id");
  assert.ok(id);
  assert.equal((await failed.json() as { error: { details: { request_id: string } } }).error.details.request_id, id);
  const event = logged.map(line => JSON.parse(line)).find(line => line.request_id === id);
  assert.equal(event.event, "chat_model_failure");
  assert.equal(event.committed, false);
  assert.doesNotMatch(logged.join(""), /private provider detail|Bearer|Hi/);
  assert.equal((await chat(key)).status, 502);
  assert.equal((await totals()).turns, 2);
});

test("a timed-out stream reports a safe request ID and releases its reservation", async t => {
  const logs: string[] = [];
  t.mock.method(console, "warn", (line: string) => logs.push(line));
  const model = new MockLanguageModelV4({ doStream: async ({ abortSignal }) => {
    assert.ok(abortSignal);
    abortSignal.throwIfAborted();
    await new Promise<void>(resolve => abortSignal.addEventListener("abort", () => resolve(), { once: true }));
    throw new Error("upstream secret");
  } });
  const { chat } = await app({ concurrent: 1, timeout: 250 }, model);
  const key = await token();
  const response = await chat(key, true);
  const body = await response.text();
  assert.match(body, /event: error/);
  assert.doesNotMatch(body, /upstream secret|event: done/);
  const failure = JSON.parse(logs[0]!);
  assert.equal(failure.category, "timeout");
  assert.equal(failure.request_id, response.headers.get("x-request-id"));
  assert.ok(body.includes(failure.request_id));
  assert.equal((await chat(key)).status, 502);
});

test("invalid or unlimited environment settings are rejected at startup", t => {
  const before = process.env.CHAT_DAILY_TURNS;
  t.after(() => {
    if (before === undefined) delete process.env.CHAT_DAILY_TURNS;
    else process.env.CHAT_DAILY_TURNS = before;
  });
  for (const value of ["-1", "bad", "Infinity", "0.5", ""]) {
    process.env.CHAT_DAILY_TURNS = value;
    assert.throws(readLimits, /Invalid CHAT_DAILY_TURNS/);
  }
});

test("diagnostics unwrap SDK retry errors and distinguish quota, timeout and service failures", () => {
  const error = (statusCode: number) => new APICallError({
    statusCode, message: "private provider response", url: "https://example.invalid", requestBodyValues: {},
  });
  const retry = new RetryError({ reason: "maxRetriesExceeded", message: "secret", errors: [error(503), error(429)] });
  assert.deepEqual(modelFailure(retry), { upstream_status: 429, category: "quota", attempts: 2 });
  assert.equal(modelFailure(error(503)).category, "upstream unavailable");
  assert.equal(modelFailure(error(504)).category, "timeout");
  assert.equal(modelFailure(error(403)).category, "permission denied");
  assert.equal(modelFailure(new Error(), AbortSignal.abort()).category, "aborted");
});
