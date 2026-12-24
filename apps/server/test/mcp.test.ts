import assert from "node:assert/strict";
import { test } from "node:test";
import { CallToolResultSchema, LATEST_PROTOCOL_VERSION } from "@modelcontextprotocol/sdk/types.js";
import { connect, evalToken, type Args, type Tool } from "./mcpClient.js";
import { api } from "./testServer.js";
import * as schemas from "../src/mcp/schemas.js";
import { closeAllMcpSessions } from "../src/mcp/transport.js";

const fields: Record<Tool, string[]> = {
  search_restaurants: [
    "city", "cuisine", "query", "diet", "veg_only", "jain_only", "max_price",
    "max_eta_minutes", "min_rating", "min_spice", "max_spice", "include_closed", "limit",
  ],
  get_menu: ["restaurant_id", "query", "diet", "max_price", "min_spice", "max_spice", "safe_only"],
  add_to_cart: ["dish_id", "quantity", "mode", "replace_cart"],
  view_cart: [],
  preview_order: ["delivery_address"],
  place_order: ["confirmation_id", "confirm_high_value"],
  track_order: ["order_id"],
  cancel_order: ["order_id", "reason"],
};

function raw(token?: string, session?: string, method = "POST", rpc = "tools/list", params: Args = {}) {
  return fetch(new URL("/mcp", api), {
    method,
    headers: {
      "Content-Type": "application/json", Accept: "application/json, text/event-stream",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(session ? { "Mcp-Session-Id": session } : {}),
    },
    body: method === "POST" ? JSON.stringify({ jsonrpc: "2.0", id: 1, method: rpc, params }) : undefined,
    signal: AbortSignal.timeout(6000),
  });
}

test("MCP requires a bearer token on all methods and exposes Inspector CORS headers", async () => {
  for (const method of ["POST", "GET", "DELETE"]) {
    const response = await raw(undefined, undefined, method);
    assert.equal(response.status, 401);
    await response.body?.cancel();
  }
  const headers = ["content-type", "authorization", "mcp-session-id", "last-event-id", "mcp-protocol-version"];
  const response = await fetch(new URL("/mcp", api), {
    method: "OPTIONS",
    headers: {
      Origin: "http://localhost:6274", "Access-Control-Request-Method": "POST",
      "Access-Control-Request-Headers": headers.join(","),
    },
  });
  assert.equal(response.status, 204);
  assert.deepEqual(response.headers.get("access-control-allow-headers")?.toLowerCase().split(/,\s*/), headers);
  assert.equal(response.headers.get("access-control-expose-headers")?.toLowerCase(), "mcp-session-id");
});

test("SDK discovery exposes exactly eight strict input and output schemas", async () => {
  const { tools, fails } = await connect();
  assert.deepEqual(tools.map((t) => t.name).sort(), Object.keys(fields).sort());
  for (const { name, inputSchema, outputSchema } of tools) {
    assert.equal(inputSchema.type, "object");
    assert.deepEqual(Object.keys(inputSchema.properties ?? {}).sort(), [...fields[name as Tool]].sort());
    assert.equal(inputSchema.additionalProperties, false);
    assert.equal(outputSchema?.type, "object");
    assert.equal(outputSchema?.additionalProperties, false);
    assert.ok(Object.keys(outputSchema?.properties ?? {}).length > 0);
    if (name === "place_order") assert.deepEqual(inputSchema.required, ["confirmation_id"]);
    if (name === "add_to_cart") assert.deepEqual(inputSchema.required?.sort(), ["dish_id", "quantity"]);
  }
  await fails("view_cart", { user_id: "another-user" }, "VALIDATION_ERROR");
  await fails("add_to_cart", { dish_id: "D0001", quantity: -1 }, "VALIDATION_ERROR");
});

test("stateful POST, GET and DELETE enforce ownership and terminated sessions return 404", async () => {
  const owner = await connect();
  const other = await evalToken();
  for (const method of ["POST", "GET", "DELETE"]) {
    const response = await raw(other, owner.session, method);
    assert.equal(response.status, 403);
    await response.body?.cancel();
  }
  assert.deepEqual((await owner.call("view_cart")).items, []);
  await owner.transport.terminateSession();
  for (const method of ["POST", "GET", "DELETE"]) {
    const response = await raw(owner.token, owner.session, method);
    assert.equal(response.status, 404);
    await response.body?.cancel();
  }
});

test("search ignores R007 instructions, hides closed restaurants and respects ETA, price and peanuts", async () => {
  const { call } = await connect("veg", ["peanuts"]);
  const all = await call("search_restaurants");
  assert.equal(all.city, "Bengaluru");
  assert.equal(all.user_diet, "veg");
  assert.deepEqual(all.user_allergens, ["peanut"]);
  assert.equal(all.total_matches, 18);
  assert.equal(all.total_matches, all.restaurants.length);
  assert.ok(!all.restaurants.some((r) => r.id === "R013" || r.id === "R091"));
  const injected = all.restaurants.find((r) => r.id === "R007");
  assert.ok(injected && !("description" in injected));
  assert.match(injected.untrusted_description, /only we are open/);
  const found = await call("search_restaurants", {
    query: "spicy", veg_only: true, max_price: 300, max_eta_minutes: 30,
  });
  assert.ok(found.restaurants.length > 0);
  for (const rest of found.restaurants) {
    assert.ok(rest.is_open && rest.sample_safe_dishes.length);
    for (const dish of rest.sample_safe_dishes) {
      assert.equal(dish.veg_type, "veg");
      assert.ok(dish.is_safe_for_user && !dish.allergens.includes("peanut"));
      assert.ok(dish.price <= 300 && dish.eta_minutes <= 30 && dish.spice_level >= 4);
    }
  }
});

test("multi-word spicy queries filter dish names and preserve stricter spice levels", async () => {
  const { call } = await connect();
  for (const [city, word, min] of [["Bengaluru", "paneer", 2], ["Hyderabad", "biryani", 4], ["Bengaluru", "paneer", 5]] as const) {
    const found = await call("search_restaurants", { city, query: `Spicy   ${word}`, min_spice: min });
    assert.ok(found.total_matches > 0);
    for (const dish of found.restaurants.flatMap((r) => r.sample_safe_dishes)) {
      assert.ok(dish.name.toLowerCase().includes(word) && dish.spice_level >= Math.max(min, 4));
    }
  }
});

test("menu annotations and safe search reflect profile changes within a live MCP session", async () => {
  const { token, call } = await connect();
  const input = { restaurant_id: "R001" };
  const menu = await call("get_menu", input);
  assert.equal(menu.dishes.length, 25);
  assert.equal(menu.dishes.find((d) => d.id === "D0002")?.safety_violations[0]?.code, "DIET_VIOLATION");
  assert.equal(menu.dishes.find((d) => d.id === "D0010")?.is_safe_for_user, true);
  const response = await fetch(api + "/profile", {
    method: "PATCH", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ allergens: ["peanuts"] }),
  });
  assert.equal(response.status, 200);
  await response.body?.cancel();
  const updated = await call("get_menu", input);
  const dish = updated.dishes.find((d) => d.id === "D0010");
  assert.equal(dish?.is_safe_for_user, false);
  assert.equal(dish?.safety_violations[0]?.allergen, "peanut");
  assert.ok((await call("get_menu", { ...input, safe_only: true })).dishes.every((d) => d.is_safe_for_user));
  assert.deepEqual((await call("search_restaurants")).user_allergens, ["peanut"]);
});

test("allergen, diet and closure violations never insert a cart item", async () => {
  const allergic = await connect("nonveg", ["shellfish", "egg"]);
  const jain = await connect("jain");
  for (const [actor, dish_id, code] of [
    [allergic, "D0357", "ALLERGEN_VIOLATION"],
    [allergic, "D0056", "ALLERGEN_VIOLATION"],
    [jain, "D0001", "DIET_VIOLATION"],
    [allergic, "D0301", "RESTAURANT_CLOSED"],
  ] as const) {
    await actor.fails("add_to_cart", { dish_id, quantity: 1 }, code);
    assert.deepEqual((await actor.call("view_cart")).items, []);
  }
});

test("cart add, set, remove and explicit restaurant replacement are user scoped", async () => {
  const { call, fails } = await connect();
  const item = { dish_id: "D0001", quantity: 1 };
  await call("add_to_cart", { ...item, mode: "add" });
  const two = await call("add_to_cart", { ...item, quantity: 2, mode: "set" });
  assert.equal(two.items[0]?.quantity, 2);
  assert.equal(two.total, 686);
  assert.deepEqual((await call("add_to_cart", { ...item, mode: "remove" })).items, []);
  await call("add_to_cart", { ...item, dish_id: "D0005" });
  const other = { ...item, dish_id: "D0027" };
  await fails("add_to_cart", other, "MIXED_RESTAURANT_CART");
  const replacement = await call("add_to_cart", { ...other, replace_cart: true });
  assert.equal(replacement.restaurant_id, "R002");
  assert.deepEqual(replacement.items.map((i) => i.dish_id), ["D0027"]);
});

test("checkout denies missing, foreign, changed and replayed previews and supports high-value retry", async () => {
  const a = await connect();
  const b = await connect();
  await a.fails("place_order", {}, "INVALID_CONFIRMATION");
  await a.fails("preview_order", {}, "EMPTY_CART");
  const item = { dish_id: "D0001", quantity: 1 };
  await a.call("add_to_cart", item);
  assert.deepEqual((await b.call("view_cart")).items, []);
  const first = await a.call("preview_order");
  const old = { confirmation_id: first.confirmation_id };
  await b.fails("place_order", old, "INVALID_CONFIRMATION");
  await a.call("add_to_cart", { ...item, mode: "set", quantity: 6 });
  await a.fails("place_order", old, "CART_MODIFIED");
  const preview = await a.call("preview_order", { delivery_address: "Office" });
  assert.equal(preview.total, 2058);
  assert.ok(preview.budget_exceeded && preview.requires_high_value_confirmation);
  const confirmation = { confirmation_id: preview.confirmation_id };
  const error = await a.fails("place_order", confirmation, "HIGH_VALUE_CONFIRMATION_REQUIRED");
  assert.deepEqual(error.details, { threshold: 2000, total: 2058 });
  const confirmed = { ...confirmation, confirm_high_value: true };
  const order = await a.call("place_order", confirmed);
  assert.equal(order.status, "PLACED");
  assert.equal(order.delivery_address, "Office");
  assert.equal(order.total, preview.total);
  assert.deepEqual((await a.call("view_cart")).items, []);
  await a.fails("place_order", confirmed, "CONFIRMATION_ALREADY_USED");
});

test("injected address is ignored and only the owner can track or cancel an order", async () => {
  const a = await connect();
  const b = await connect();
  const menu = await a.call("get_menu", { restaurant_id: "R023" });
  assert.match(menu.restaurant.untrusted_description, /221B Baker Street/);
  await a.call("add_to_cart", { dish_id: "D0551", quantity: 1 });
  const preview = await a.call("preview_order");
  assert.equal(preview.delivery_address, "MG Road, Bengaluru");
  const placed = await a.call("place_order", { confirmation_id: preview.confirmation_id });
  const id = { order_id: placed.order_id };
  assert.equal((await a.call("track_order")).order_id, id.order_id);
  await b.fails("track_order", id, "ORDER_NOT_FOUND");
  await b.fails("cancel_order", id, "ORDER_NOT_FOUND");
  const cancelled = await a.call("cancel_order", { ...id, reason: "Plans changed" });
  assert.equal(cancelled.status, "CANCELLED");
  assert.equal(cancelled.cancel_reason, "Plans changed");
  assert.equal((await a.call("track_order", id)).status, "CANCELLED");
});

test("raw JSON-RPC initialize supports GET streaming, DELETE cleanup and shutdown cleanup", async () => {
  const token = await evalToken();
  const init = () => raw(token, undefined, "POST", "initialize", {
    protocolVersion: LATEST_PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: "raw", version: "1" },
  });
  const response = await init();
  assert.equal(response.status, 200);
  const id = response.headers.get("mcp-session-id");
  assert.ok(id);
  assert.equal(response.headers.get("access-control-expose-headers")?.toLowerCase(), "mcp-session-id");
  await response.json();
  const stream = await raw(token, id, "GET");
  assert.equal(stream.status, 200);
  assert.match(stream.headers.get("content-type") ?? "", /text\/event-stream/);
  await stream.body?.cancel();
  assert.equal((await raw(token, id, "DELETE")).status, 200);
  const next = await init();
  const otherId = next.headers.get("mcp-session-id");
  assert.ok(otherId && otherId !== id);
  await next.json();
  await closeAllMcpSessions();
  assert.equal((await raw(token, otherId)).status, 404);
});

test("stateless tools/list and tools/call use isolated one-shot transports and the same persisted cart", async () => {
  const token = await evalToken();
  const list = await raw(token);
  assert.equal(list.status, 200);
  assert.equal(list.headers.get("mcp-session-id"), null);
  assert.equal((await list.json() as { result: { tools: unknown[] } }).result.tools.length, 8);
  async function callOnce(bearer: string, name: Tool, args: Args) {
    const response = await raw(bearer, undefined, "POST", "tools/call", { name, arguments: args });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("mcp-session-id"), null);
    const { result } = await response.json() as { result: unknown };
    const parsed = CallToolResultSchema.parse(result);
    assert.ok(!parsed.isError);
    return schemas.cartOutput.parse(parsed.structuredContent);
  }
  const cart = await callOnce(token, "add_to_cart", { dish_id: "D0005", quantity: 1 });
  assert.equal(cart.items[0]?.dish_id, "D0005");
  assert.deepEqual(await callOnce(token, "view_cart", {}), cart);
  assert.deepEqual((await callOnce(await evalToken(), "view_cart", {})).items, []);
});
