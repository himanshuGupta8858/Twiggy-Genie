import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { pool } from "../apps/server/dist/db/connection.js";
import { startServer } from "../apps/server/dist/index.js";
import { createApp } from "../apps/server/dist/app.js";
import { stopAllTimers } from "../apps/server/dist/services/orderSimulator.js";

const schema = "twiggy_smoke_" + randomBytes(12).toString("hex");
process.env.PGOPTIONS = "-c search_path=" + schema;
process.env.AUTH_SECRET = randomBytes(32).toString("base64url");
process.env.ORDER_STEP_MS = "1000";
process.env.DISABLE_EXTERNAL_WEATHER = "true";
let created = false;
const servers = [];
const origin = server => "http://127.0.0.1:" + server.address().port;

async function httpChecks(url) {
  let token;
  async function call(path, status, data) {
    const res = await fetch(url + path, {
      method: data ? "POST" : "GET",
      headers: { "Content-Type": "application/json", ...(token && { Authorization: "Bearer " + token }) },
      body: data ? JSON.stringify(data) : undefined,
    });
    assert.equal(res.status, status, path);
    assert.match(res.headers.get("content-type"), /application\/json/);
    return res.json();
  }
  const home = await fetch(url);
  assert.equal(home.status, 200);
  assert.match(home.headers.get("content-type"), /text\/html/);
  const html = await home.text();
  assert.match(html, /id="root"/);
  const asset = html.match(/src="(\/assets\/[^"]+\.js)"/)?.[1];
  assert.ok(asset);
  assert.equal((await fetch(url + asset)).status, 200);
  assert.equal(await (await fetch(url + "/chat/return")).text(), html);
  console.log("GET / -> 200 HTML. React bundle and SPA deep link -> 200.");
  assert.deepEqual(await call("/api/health", 200), { ok: true });
  assert.equal((await call("/api/unknown", 404)).error.code, "NOT_FOUND");
  console.log('GET /api/health -> 200 {"ok":true}. GET /api/unknown -> 404 JSON NOT_FOUND.');
  const account = await call("/api/eval/token", 200, {
    city: "Bengaluru", diet: "veg", allergens: ["peanut"], budget: 500,
  });
  token = account.token;
  assert.ok(token);
  assert.equal((await call("/api/profile", 200)).user.id, account.profile.id);
  console.log("POST /api/eval/token -> 200. GET /api/profile -> 200, matching user.");
  const { restaurants } = await call("/api/restaurants", 200);
  const dish = restaurants.find(r => r.sample_safe_dishes.length)?.sample_safe_dishes[0];
  assert.ok(dish?.is_safe_for_user);
  const cart = await call("/api/cart/items", 200, { dish_id: dish.id, mode: "set", quantity: 2 });
  assert.equal(cart.total, dish.price * 2);
  assert.equal((await call("/api/cart", 200)).items[0].quantity, 2);
  console.log(`GET /api/restaurants -> 200, ${restaurants.length} open restaurants. POST /api/cart/items -> 200, 2 × ${dish.id}, ₹${cart.total}.`);
}

try {
  await pool.query(`CREATE SCHEMA ${schema}`);
  created = true;
  assert.equal((await pool.query("SELECT current_schema() AS name")).rows[0].name, schema);
  const production = await startServer(0);
  servers.push(production);
  await httpChecks(origin(production));
  if (process.argv.includes("--browser")) {
    // Exercise the same compiled app and database with a scripted model, never Vertex credentials.
    const { runBrowser, chatModel } = await import("./web-browser.mjs");
    const server = createApp(chatModel(pool)).listen(0, "127.0.0.1");
    servers.push(server);
    await once(server, "listening");
    await runBrowser(origin(server));
  }
} finally {
  stopAllTimers();
  for (const server of servers) {
    await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
  }
  try {
    if (created) await pool.query(`DROP SCHEMA ${schema} CASCADE`);
  } finally {
    await pool.end();
  }
  console.log("Temporary servers stopped, smoke schema removed and PostgreSQL pool closed.");
}
