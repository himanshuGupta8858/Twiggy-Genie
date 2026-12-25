import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { pool } from "../apps/server/dist/db/connection.js";
import { seedDatabase } from "../apps/server/dist/db/seed.js";
import { ensureSchema } from "../apps/server/dist/db/migrate.js";
import { createApp } from "../apps/server/dist/app.js";
import { stopAllTimers } from "../apps/server/dist/services/orderSimulator.js";
import { closeAllMcpSessions } from "../apps/server/dist/mcp/transport.js";

export async function withDemo(work, model) {
  const schema = "twiggy_demo_" + randomBytes(12).toString("hex");
  Object.assign(process.env, { PGOPTIONS: "-c search_path=" + schema, AUTH_SECRET: randomBytes(32).toString("hex") });
  let created = false, server;
  try {
    await pool.query("CREATE SCHEMA " + schema);
    created = true;
    assert.equal((await pool.query("SELECT current_schema() AS name")).rows[0].name, schema);
    await ensureSchema();
    await seedDatabase();
    server = createApp(model).listen(0, "127.0.0.1");
    await once(server, "listening");
    const origin = "http://127.0.0.1:" + server.address().port;
    const res = await fetch(origin + "/api/eval/token", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ city: "Bengaluru", diet: "veg", allergens: ["peanut"], budget: 300 }) });
    assert.equal(res.status, 200);
    const { token } = await res.json();
    assert.ok(token);
    const update = await fetch(origin + "/api/profile", { method: "PATCH",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
      body: JSON.stringify({ name: "Mira" }) });
    assert.ok(update.ok);
    await work({ origin, token });
  } finally {
    stopAllTimers();
    try {
      if (server) await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
      await closeAllMcpSessions();
    } finally {
      try { if (created) await pool.query("DROP SCHEMA " + schema + " CASCADE"); }
      finally { await pool.end(); }
    }
  }
}

export async function openChat(browser, { origin, token }, viewport = { width: 1440, height: 900 }) {
  const page = await browser.newPage({ viewport });
  await page.addInitScript(({ origin, token }) => {
    if (location.origin === origin) localStorage.setItem("twiggy.token", token);
  }, { origin, token });
  await page.goto(origin);
  await page.getByText("Light Jain lunch", { exact: true }).waitFor();
  await page.evaluate(() => document.fonts.ready);
  return page;
}
