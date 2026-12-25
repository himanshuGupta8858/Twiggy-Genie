import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { test } from "node:test";
import { approvalFor, lastPreview } from "../src/agent/approval.js";
import { runAgentTurn } from "../src/agent/runner.js";
import { mealTime, weatherFor } from "../src/routes/context.js";
import { createEvalToken } from "../src/services/auth.js";
import { searchRestaurants } from "../src/services/catalog.js";
import { groupView, importGroup } from "../src/services/groupOrders.js";
import { mock } from "./mockModel.js";
import { api } from "./testServer.js";

const account = (options = {}) => createEvalToken({ city: "Bengaluru", diet: "veg", ...options });
type Group = Awaited<ReturnType<typeof groupView>>;
type Imported = Awaited<ReturnType<typeof importGroup>>;
type Created = { code: string; share_path: string; group: Group };
async function request<T>(path: string, token?: string, body?: unknown, expected = 200) {
  const res = await fetch(api + path, {
    method: body === undefined ? "GET" : "POST",
    headers: { "Content-Type": "application/json", ...(token && { Authorization: "Bearer " + token }) },
    body: JSON.stringify(body),
  });
  const json = await res.json();
  assert.equal(res.status, expected, `${path} returned ${res.status}, expected ${expected}`);
  return json as T;
}
async function rejected(path: string, body: unknown, status: number, code: string, token?: string) {
  const result = await request<{ error: { code: string } }>(path, token, body, status);
  assert.equal(result.error.code, code);
}
const line = (dish_id: string, participant_name = "Asha", quantity = 1, mode = "add") =>
  ({ dish_id, participant_name, quantity, mode });

test("Hinglish catalog phrases retain dish names, profile safety and stricter spice bounds", async () => {
  const { profile } = await account({ allergens: ["peanut"] });
  for (const query of ["teekha", "chatpata", "masaledar", "kam teekha", "halka", "mild", "meetha", "mithai",
    "bina pyaz lehsun", "shuddh jain", "teekha paneer"]) {
    const result = await searchRestaurants(profile, { query });
    const dishes = result.flatMap(r => r.sample_safe_dishes);
    assert.ok(dishes.length, query);
    assert.ok(dishes.every(d => d.is_safe_for_user && !d.allergens.includes("peanut")));
    if (/^kam|halka|mild/.test(query)) assert.ok(dishes.every(d => d.spice_level <= 2));
    else if (/meetha|mithai/.test(query)) assert.ok(result.every(r => r.cuisine === "Desserts"));
    else if (/jain|pyaz/.test(query)) assert.ok(dishes.every(d => d.jain_friendly));
    else assert.ok(dishes.every(d => d.spice_level >= 4));
    if (query.includes("paneer")) assert.ok(dishes.every(d => /paneer/i.test(d.name)));
  }
  const mild = await searchRestaurants(profile, { query: "kam teekha", max_spice: 1 });
  assert.ok(mild.flatMap(r => r.sample_safe_dishes).every(d => d.spice_level <= 1));
});

test("Hinglish accepts only whole approvals and keeps ambiguous edits out of the cart", async () => {
  for (const phrase of ["haan", "haan ji", "Haan kar do!", "haan order kar do", "theek hai kar do", "order bhej do"]) {
    const state = approvalFor([], phrase, 300);
    assert.ok(state.accepted && !state.canPlace);
  }
  for (const phrase of ["nahi mat karo", "nahi", "ruko", "haan lekin ruko", "haan agar sasta hai", "cancel", "haan do kar do"]) {
    assert.equal(approvalFor([], phrase, 300).accepted, false);
  }
  const { profile } = await account();
  for (const message of ["kuch accha sa", "do kar do", "nahi mat karo", "ruko"]) {
    const turn = await runAgentTurn(profile, { message, overrideModel: mock(
      ["add_to_cart", { dish_id: "D0001", quantity: 2 }], "Kya pasand hai?") });
    if (message === "kuch accha sa" || message === "do kar do") {
      assert.deepEqual(turn.tool_calls, []);
      assert.equal(turn.usage.totalTokens, 0);
    } else assert.equal(turn.tool_calls[0]?.errorCode, "CLARIFICATION_REQUIRED");
    assert.equal(turn.cart.items.length, 0);
  }
  const stop = await runAgentTurn(profile, { message: "order cancel mat karo",
    overrideModel: mock(["cancel_order", { order_id: "ORD-TEST" }], "Theek hai.") });
  assert.equal(stop.tool_calls[0]?.errorCode, "CANCELLATION_NOT_REQUESTED");
});

test("Hinglish agent with live MCP waits for a second approval above budget and ₹2,000", async () => {
  const { profile } = await account({ budget: 300 });
  const model = mock(["search_restaurants", { query: "teekha" }], ["add_to_cart", { dish_id: "D0001", quantity: 6 }],
    ["preview_order", {}], "Dosa taiyaar hai.");
  const first = await runAgentTurn(profile, { message: "bhai chhe teekha dosa bhej do", overrideModel: model,
    context: { time_of_day: "Dinner", weather: { condition: "Clear" }, language_hint: "hi-IN" } });
  const prompt = JSON.stringify(model.doStreamCalls[0]?.prompt);
  assert.match(prompt, /Hinglish/);
  assert.match(prompt, /Dinner/);
  assert.match(first.reply, /Order kar doon/);
  const confirmation_id = lastPreview(first.tool_calls)!.confirmation_id;
  const place = () => mock(["place_order", { confirmation_id, confirm_high_value: true }], "Ho gaya.");
  const second = await runAgentTurn(profile, { message: "haan order kar do", overrideModel: place() });
  assert.equal(second.order, null);
  assert.match(second.reply, /₹300.*₹2,000.*Ek baar aur/);
  assert.deepEqual(second.tool_calls, []);
  assert.equal(second.usage.totalTokens, 0);
  const final = await runAgentTurn(profile, { message: "haan ji", overrideModel: place() });
  assert.equal(final.order?.total, 2058);
});

test("IST boundaries, public context and authenticated diet, allergy and budget suggestions work offline", async () => {
  for (let h = 0; h < 24; h++) {
    const time = mealTime(new Date(Date.UTC(2026, 1, 2, h - 5, -30)));
    assert.equal(time.ist_hour, h);
    const expected = h <= 4 || h === 23 ? "Late Night" : h <= 10 ? "Morning Breakfast" :
      h <= 15 ? "Lunch" : h <= 18 ? "Evening Chai & Snacks" : "Dinner";
    assert.equal(time.time_slot, expected);
  }
  type Context = { city: string; weather: { source: string }; suggestions: { prompt: string }[]; ist_hour: number; time_slot: string };
  assert.equal(process.env.DISABLE_EXTERNAL_WEATHER, "true");
  const path = "/context/suggestions";
  assert.equal((await request<Context>(path + "?city=Delhi")).city, "Delhi");
  await rejected(path + "?city=unknown", undefined, 400, "VALIDATION_ERROR");
  await rejected(path, undefined, 401, "UNAUTHORIZED", "bad");
  const { token } = await account({ city: "Pune", diet: "jain", budget: 325, allergens: ["soy"] });
  const ctx = await request<Context>(path, token);
  assert.equal(ctx.city, "Pune");
  assert.ok(ctx.ist_hour >= 0 && ctx.ist_hour < 24 && ctx.time_slot);
  assert.equal(ctx.weather.source, "fallback");
  assert.equal(ctx.suggestions.length, 3);
  for (const s of ctx.suggestions) assert.match(s.prompt, /Jain.*₹325.*soy/);
});

test("city weather shares in-flight requests, maps rain and falls back on network failure without going online", async t => {
  const weather = t.mock.method(globalThis, "fetch", async (url: string, options: RequestInit) => {
    assert.match(url, /api\.open-meteo\.com.*temperature_2m,weather_code/);
    assert.ok(options.signal instanceof AbortSignal);
    if (url.includes("19.076")) throw new Error("offline");
    return Response.json({ current: { temperature_2m: 22, weather_code: 63 } });
  });
  process.env.DISABLE_EXTERNAL_WEATHER = "false";
  try {
    const [a,b] = await Promise.all([weatherFor("Pune"), weatherFor("Pune")]);
    assert.deepEqual(a, b);
    assert.deepEqual(a, { condition: "Rain", source: "open-meteo", temperature_c: 22 });
    assert.deepEqual(await weatherFor("Pune"), a);
    assert.equal(weather.mock.callCount(), 1);
    assert.equal((await weatherFor("Mumbai")).source, "fallback");
  } finally {
    process.env.DISABLE_EXTERNAL_WEATHER = "true";
    weather.mock.restore();
  }
});

test("a failed primary forecast uses the city-level backup and caches the result", async t => {
  const weather = t.mock.method(globalThis, "fetch", async (url: string, options: RequestInit) => {
    if (url.includes("open-meteo")) return new Response(null, { status: 429 });
    assert.match(url, /api\.met\.no.*lat=28.6139&lon=77.2090/);
    assert.match(new Headers(options.headers).get("user-agent")!, /TwiggyGenie/);
    return Response.json({ properties: { timeseries: [{ time: new Date(Date.now() - 1000).toISOString(), data: {
      instant: { details: { air_temperature: 19 } },
      next_1_hours: { summary: { symbol_code: "rainshowersandthunder_day" } },
    } }] } });
  });
  process.env.DISABLE_EXTERNAL_WEATHER = "false";
  try {
    const result = await weatherFor("Delhi");
    assert.deepEqual(result, { source: "met.no", condition: "Thunderstorms", temperature_c: 19 });
    assert.deepEqual(await weatherFor("Delhi"), result);
    assert.equal(weather.mock.callCount(), 2);
  } finally {
    process.env.DISABLE_EXTERNAL_WEATHER = "true";
    weather.mock.restore();
  }
});

test("public group link, live SSE, single restaurant, owner import with diet and allergy skips, and no replay", async () => {
  const host = await account({ allergens: ["peanut"] }), other = await account();
  const { group, code, share_path } = await request<Created>("/group-orders", host.token, {}, 201);
  const path = "/group-orders/" + code;
  assert.match(code, /^TWIG-[A-Z0-9]{4}$/);
  assert.equal(share_path, "/group/" + code);
  if (existsSync(new URL("../../web/dist/index.html", import.meta.url))) {
    const page = await fetch(new URL(share_path, api));
    assert.equal(page.status, 200);
    assert.match(page.headers.get("content-type")!, /text\/html/);
    assert.match(await page.text(), /id="root"/);
  }
  assert.equal(group.restaurant, null);
  assert.ok(group.restaurants.length > 0 && group.restaurants.every(r => r.is_open && r.city === "Bengaluru"));
  assert.equal("host_user_id" in group || "address" in group || "allergens" in group, false);
  const stream = await fetch(api + path + "/stream", { signal: AbortSignal.timeout(15000) });
  const reader = stream.body!.pipeThrough(new TextDecoderStream()).getReader();
  let events = "";
  async function until(text: string) {
    while (!events.includes(text)) {
      const { done, value } = await reader.read();
      assert.ok(!done); events += value;
    }
  }
  try {
    await until(": connected");
    await rejected(path + "/items", line("D0301"), 400, "RESTAURANT_CLOSED");
    await rejected(path + "/items", line("D9999"), 404, "DISH_NOT_FOUND");
    await rejected(path + "/items", line("D0026"), 409, "CITY_MISMATCH");
    const first = await request<Group>(path + "/items", "", line("D0001"));
    await until("event: group_updated");
    assert.equal(first.restaurant?.id, "R001");
    assert.equal(first.menu.length, 25);
    assert.equal(first.menu.find(d => d.id === "D0010")?.is_safe_for_host, false);
    await rejected(path + "/items", line("D0601"), 409, "MIXED_RESTAURANT_GROUP");
    await request(path + "/items", "", line("D0001", "Asha", 2, "set"));
    await request(path + "/items", "", line("D0002", "Asha"));
    await request(path + "/items", "", line("D0010", "Sam"));
    const view = await request<Group>(path);
    assert.equal(view.participant_count, 2);
    assert.equal(view.subtotal, 2 * 343 + 286 + 228);
    await rejected(path + "/import-to-cart", {}, 403, "FORBIDDEN", other.token);
    await rejected(path + "/import-to-cart", {}, 401, "UNAUTHORIZED");
    const result = await request<Imported>(path + "/import-to-cart", host.token, {});
    await until('"status":"IMPORTED"');
    assert.deepEqual(result.cart.items.map(i => [i.dish_id, i.quantity]), [["D0001", 2]]);
    assert.equal(result.imported_items.length, 1);
    assert.deepEqual(result.skipped_unsafe_items.map(i => i.violations[0]?.code), ["DIET_VIOLATION", "ALLERGEN_VIOLATION"]);
    assert.equal((await request<Group>(path)).status, "IMPORTED");
    await rejected(path + "/items", line("D0001"), 409, "GROUP_CLOSED");
    await rejected(path + "/import-to-cart", {}, 409, "GROUP_CLOSED", host.token);
  } finally { await reader.cancel(); }
});

test("competing first dishes lock one restaurant, and a new group inherits the host cart", async () => {
  const { token } = await account();
  const { code } = await request<Created>("/group-orders", token, {}, 201);
  const path = "/group-orders/" + code;
  const results = await Promise.all(["D0001", "D0601"].map(d => fetch(api + path + "/items", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(line(d)),
  })));
  assert.deepEqual(results.map(r => r.status).sort(), [200,409]);
  const { items } = await request<Group>(path);
  assert.equal(items.length, 1);
  const removed = await request<Group>(path + "/items", "", line(items[0]!.dish_id, "Asha", 0, "remove"));
  assert.equal(removed.subtotal, 0);
  await request("/cart/items", token, { dish_id: "D0005", quantity: 1 });
  const next = await request<Created>("/group-orders", token, {}, 201);
  assert.equal(next.group.restaurant?.id, "R001");
});

test("a mixed cart blocks import, a profile change is respected and simultaneous retries import only once", async () => {
  const { token } = await account({ diet: "nonveg" });
  const { code } = await request<Created>("/group-orders", token, { restaurant_id: "R001" }, 201);
  const path = "/group-orders/" + code;
  await request(path + "/items", "", line("D0001"));
  const group = await request<Group>(path + "/items", "", line("D0002"));
  assert.ok(group.items.every(i => i.is_safe_for_host));
  await request("/cart/items", token, { dish_id: "D0601", quantity: 1 });
  await rejected(path + "/import-to-cart", {}, 409, "MIXED_RESTAURANT_CART", token);
  assert.equal((await request<Group>(path)).status, "OPEN");
  assert.deepEqual((await request<Imported["cart"]>("/cart", token)).items.map(i => i.dish_id), ["D0601"]);
  const headers = { Authorization: "Bearer " + token, "Content-Type": "application/json" };
  assert.equal((await fetch(api + "/cart", { method: "DELETE", headers })).status, 200);
  assert.equal((await fetch(api + "/profile", {
    method: "PATCH", headers, body: JSON.stringify({ diet: "veg" }),
  })).status, 200);
  const retry = () => fetch(api + path + "/import-to-cart", { method: "POST", headers, body: "{}" });
  const results = await Promise.all([retry(), retry()]);
  assert.deepEqual(results.map(r => r.status).sort(), [200, 409]);
  const receipt = await results.find(r => r.ok)!.json() as Imported;
  assert.deepEqual(receipt.skipped_unsafe_items.map(i => i.violations[0]?.code), ["DIET_VIOLATION"]);
  const cart = await request<Imported["cart"]>("/cart", token);
  assert.deepEqual(cart.items.map(i => [i.dish_id, i.quantity]), [["D0001", 1]]);
});
