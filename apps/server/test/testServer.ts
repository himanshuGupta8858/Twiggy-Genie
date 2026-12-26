import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import type { Server } from "node:http";
import { after, before } from "node:test";
import { pool } from "../src/db/connection.js";
import { startServer } from "../src/index.js";
import { closeAllMcpSessions } from "../src/mcp/transport.js";
import { stopAllTimers } from "../src/services/orderSimulator.js";

// node:test runs each suite in its own process, with an independent schema and ephemeral port.
const schema = `twiggy_test_${randomBytes(12).toString("hex")}`;
let created = false;
let server: Server | undefined;
export let api: string;

before(async () => {
  // Use the production interval during checkout. Lifecycle tests accelerate
  // only after a listener is connected or a restart fixture is in place.
  process.env.ORDER_STEP_MS = "8000";
  process.env.DISABLE_EXTERNAL_WEATHER = "true";
  process.env.AUTH_SECRET = randomBytes(32).toString("base64url");
  // Restrict all pool connections to this suite's schema, even during boot recovery.
  process.env.PGOPTIONS = `-c search_path=${schema}`;
  await pool.query(`CREATE SCHEMA ${schema}`);
  created = true;
  assert.equal((await pool.query("SELECT current_schema() AS name")).rows[0].name, schema);
  await listen();
});

export async function listen() {
  server = await startServer(0);
  const address = server.address();
  assert.ok(address && typeof address === "object");
  api = `http://127.0.0.1:${address.port}/api`;
}

export async function closeServer() {
  await stopAllTimers();
  await closeAllMcpSessions();
  const active = server;
  if (!active) return;
  server = undefined;
  await new Promise<void>((resolve) => {
    active.close(() => resolve());
    active.closeAllConnections();
  });
}

after(async () => {
  await closeServer();
  try {
    if (created) await pool.query(`DROP SCHEMA ${schema} CASCADE`);
  } finally {
    await pool.end();
  }
});
