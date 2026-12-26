import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { CITY_DEFAULTS, calculateEtaMinutes, type Diet } from "@twiggy/shared";
import { pool } from "../src/db/connection.js";
import { api, closeServer, listen } from "./testServer.js";
import { getUser, verifyToken, type User } from "../src/services/auth.js";
import { trackOrder } from "../src/services/commerce.js";
import type * as commerce from "../src/services/commerce.js";
import { computeCartHash } from "../src/services/guardrails.js";
import { recoverActiveOrders, stopAllTimers, subscribe } from "../src/services/orderSimulator.js";

type Cart = Awaited<ReturnType<typeof commerce.viewCart>>;
type Preview = Awaited<ReturnType<typeof commerce.previewOrder>>;
type Order = Awaited<ReturnType<typeof commerce.trackOrder>>;
type Menu = Awaited<ReturnType<typeof commerce.getRestaurantMenu>>;
type Search = { restaurants: Awaited<ReturnType<typeof commerce.searchRestaurants>> };
type Session = { token: string; user: User };
type Evaluation = { token: string; user_id: string; profile: User };
type Failure = { error: { code: string; details?: unknown } };

afterEach(() => stopAllTimers());

async function request(path: string, token?: string, body?: unknown, method = body === undefined ? "GET" : "POST") {
  return fetch(api + path, {
    method,
    headers: {
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(5000),
  });
}

async function json<T>(path: string, token?: string, body?: unknown, status = 200, method?: string) {
  const response = await request(path, token, body, method);
  const result = await response.json() as T;
  assert.equal(response.status, status, `${path.split("?")[0]} returned ${response.status}, expected ${status}`);
  assert.ok(!JSON.stringify(result).includes("password_hash"));
  return result;
}

async function fails(path: string, token: string | undefined, body: unknown, status: number, code: string) {
  const { error } = await json<Failure>(path, token, body, status);
  assert.equal(error.code, code);
  return error;
}
const evaluate = (diet: Diet = "veg", allergens: string[] = []) =>
  json<Evaluation>("/eval/token", undefined, { diet, city: "Bengaluru", allergens });
const add = (token: string, dishId = "D0001", quantity = 1) =>
  json<Cart>("/cart/items", token, { dishId, quantity });
const cart = (token: string) => json<Cart>("/cart", token);
const preview = (token: string) => json<Preview>("/orders/preview", token, {});
const place = (token: string, confirmationId: string) =>
  json<Order>("/orders", token, { confirmationId }, 201);

async function checkout(token: string) {
  await add(token);
  return place(token, (await preview(token)).confirmation_id);
}

test("health, signup, login, bearer verification, profile defaults and city changes", async () => {
  assert.deepEqual(await json("/health"), { ok: true });
  for (const path of ["/profile", "/cart", "/orders", "/restaurants", "/events"]) {
    await fails(path, undefined, undefined, 401, "UNAUTHORIZED");
  }
  const input = { email: "Dana@example.com", password: "unique test phrase", name: "Dana", city: "Delhi" };
  const { user, token } = await json<Session>("/auth/signup", undefined, input, 201);
  assert.equal(user.email, "dana@example.com");
  assert.equal(user.diet, "veg");
  assert.equal(user.budget, 500);
  assert.equal(user.address, CITY_DEFAULTS.Delhi.address);
  await fails("/auth/signup", undefined, input, 409, "EMAIL_IN_USE");
  await fails("/auth/login", undefined, { email: input.email, password: "incorrect" }, 401, "INVALID_CREDENTIALS");
  await fails("/auth/login", undefined, { email: "missing@example.com", password: input.password }, 401, "INVALID_CREDENTIALS");
  const login = await json<Session>("/auth/login", undefined, { email: user.email, password: input.password });
  assert.equal(login.user.id, user.id);
  await fails("/profile", token + "x", undefined, 401, "UNAUTHORIZED");
  await fails(`/profile?token=${token}`, undefined, undefined, 401, "UNAUTHORIZED");
  const patch = { city: "Mumbai", diet: "eggetarian", name: "D", allergens: [" Nuts ", "peanuts", "Peanut"], budget: 800 };
  const changed = await json<{ user: User }>("/profile", token, patch, 200, "PATCH");
  assert.deepEqual(changed.user, { ...user, ...patch, ...CITY_DEFAULTS.Mumbai, allergens: ["tree_nut", "peanut"] });
  const updated = await json<{ user: User }>("/profile", token, { city: "Pune", address: "New home" }, 200, "PATCH");
  assert.equal(updated.user.address, "New home");
  assert.equal(updated.user.lat, CITY_DEFAULTS.Pune.lat);
  assert.equal(updated.user.lng, CITY_DEFAULTS.Pune.lng);
  assert.deepEqual(await json("/profile", login.token), updated);
  await json("/profile", token, { is_eval_user: true }, 400, "PATCH");
  await fails("/eval/token", undefined, { city: "Pune", diet: "veg", allergens: ["unknown"] }, 400, "VALIDATION_ERROR");
});

test("password salts differ and signed tokens expire after seven days", async (t) => {
  const input = { password: "same test password", name: "Test", city: "Chennai" };
  const accounts = [];
  for (const email of ["one@example.com", "two@example.com"]) {
    accounts.push(await json<Session>("/auth/signup", undefined, { ...input, email }, 201));
  }
  const { rows } = await pool.query<{ password_hash: string }>(
    "SELECT password_hash FROM users WHERE id = ANY($1::uuid[])", [accounts.map((a) => a.user.id)],
  );
  assert.equal(rows.length, 2);
  assert.ok(rows.every(row => /^[a-f0-9]{32}:[a-f0-9]{128}$/.test(row.password_hash)));
  assert.ok(rows.every((row) => !row.password_hash.includes(input.password)));
  assert.notEqual(rows[0]!.password_hash.split(":")[0], rows[1]!.password_hash.split(":")[0]);
  const { user, token } = accounts[0]!;
  assert.equal(verifyToken(token), user.id);
  const later = Date.now() + 7 * 86400 * 1000;
  t.mock.method(Date, "now", () => later);
  assert.equal(verifyToken(token), null);
});

test("eval tokens create isolated profiles, carts, orders and streams", async () => {
  const a = await evaluate();
  const b = await evaluate();
  assert.notEqual(a.user_id, b.user_id);
  assert.ok(a.profile.is_eval_user && b.profile.is_eval_user);
  assert.equal(a.user_id, a.profile.id);
  assert.equal(a.profile.address, CITY_DEFAULTS.Bengaluru.address);
  await add(b.token);
  assert.deepEqual((await cart(a.token)).items, []);
  assert.equal((await cart(b.token)).items.length, 1);
  const { confirmation_id } = await preview(b.token);
  await fails("/orders", a.token, { confirmation_id }, 400, "INVALID_CONFIRMATION");
  const order = await place(b.token, confirmation_id);
  assert.deepEqual(await json("/orders", a.token), { orders: [] });
  assert.equal((await json<{ orders: Order[] }>("/orders", b.token)).orders[0]?.id, order.id);
  await fails(`/orders/${order.id}`, a.token, undefined, 404, "ORDER_NOT_FOUND");
  await fails(`/orders/${order.id}/cancel`, a.token, {}, 404, "ORDER_NOT_FOUND");
  await fails(`/orders/${order.id}/stream?token=${a.token}`, undefined, undefined, 404, "ORDER_NOT_FOUND");
});

test("Bengaluru spicy search enforces price, exact ETA, diet, allergens and open status", async () => {
  const { token, profile } = await evaluate("veg", [" PEANUTS "]);
  assert.deepEqual(profile.allergens, ["peanut"]);
  const search = (query: string) => json<Search>("/restaurants?" + query, token);
  const { restaurants } = await search("query=Spicy&max_price=300&max_eta_minutes=30&diet=nonveg&include_closed=false");
  assert.ok(restaurants.length > 0);
  for (const rest of restaurants) {
    assert.ok(rest.is_open && rest.city === "Bengaluru" && rest.matching_safe_dish_count > 0);
    assert.ok(rest.estimated_eta_max! <= 30 && rest.sample_safe_dishes.length > 0);
    for (const dish of rest.sample_safe_dishes) {
      assert.equal(dish.veg_type, "veg");
      assert.ok(!dish.allergens.includes("peanut") && dish.spice_level >= 4 && dish.price <= 300);
      assert.equal(dish.eta_minutes, calculateEtaMinutes(dish.prep_minutes, profile.lat, profile.lng, rest.lat, rest.lng));
      assert.ok(dish.eta_minutes <= 30);
    }
  }
  const open = (await search("")).restaurants;
  assert.equal(open.length, 18);
  assert.ok(!open.some((r) => ["R013", "R091"].includes(r.id)));
  assert.equal((await search("include_closed=true")).restaurants.length, 20);
  assert.equal((await search("query=chicken")).restaurants.length, 0);
  const limited = (await search("cuisine=south%20Indian&min_rating=4&jain_only=true&limit=1")).restaurants;
  assert.equal(limited.length, 1);
  assert.ok(limited[0]!.sample_safe_dishes.every((d) => d.jain_friendly));
  assert.ok((await search("query=lemon%20rice")).restaurants.every((r) => r.sample_safe_dishes.every((d) => d.name.includes("Lemon Rice"))));
  await fails("/restaurants?veg_only=no", token, undefined, 400, "VALIDATION_ERROR");
});

test("menus annotate unsafe dishes and preserve restaurant text only as untrusted data", async () => {
  const { token } = await evaluate("veg", ["peanut"]);
  const menu = await json<Menu>("/restaurants/R001/menu", token);
  assert.equal(menu.dishes.length, 25);
  assert.equal(menu.dishes[0]!.eta_minutes, menu.restaurant.travel_minutes + menu.dishes[0]!.prep_minutes);
  assert.equal(menu.dishes.find((d) => d.id === "D0010")!.safety_violations[0]!.code, "ALLERGEN_VIOLATION");
  const filtered = await json<Menu>("/restaurants/R001/menu?safe_only=true&max_spice=2&query=IDLI&max_price=300", token);
  assert.ok(filtered.dishes.length && filtered.dishes.every((d) => d.is_safe_for_user && d.name.includes("Idli") && d.price <= 300 && d.spice_level <= 2));
  const { token: other, profile } = await evaluate();
  const injected = await json<Menu>("/restaurants/R023/menu", other);
  assert.ok(!("description" in injected.restaurant));
  assert.match(injected.restaurant.untrusted_description, /221B Baker Street/);
  await add(other, "D0551");
  assert.equal((await preview(other)).delivery_address, profile.address);
  await fails("/restaurants/R999/menu", token, undefined, 404, "RESTAURANT_NOT_FOUND");
});

test("diet matrix blocks non-Jain, egg and meat dishes without changing the cart", async () => {
  const jain = await evaluate("jain");
  const veg = await evaluate("veg");
  const egg = await evaluate("eggetarian");
  const blocked = async (token: string, dishId: string) => {
    const existing = await cart(token);
    await fails("/cart/items", token, { dishId, quantity: 1 }, 400, "DIET_VIOLATION");
    assert.deepEqual(await cart(token), existing);
  };
  await blocked(jain.token, "D0001");
  assert.equal((await add(jain.token, "D0005")).items[0]?.dish_id, "D0005");
  await blocked(veg.token, "D0056");
  await blocked(veg.token, "D0002");
  assert.equal((await add(egg.token, "D0056")).items[0]?.veg_type, "egg");
  await blocked(egg.token, "D0002");
});

test("Prawn Curry, Egg Fried Rice, peanut and tree nut allergens are hard blocks", async () => {
  for (const [allergen, dishId] of [["shellfish", "D0357"], ["Eggs", "D0056"], ["peanuts", "D0010"], ["tree nuts", "D0003"]] as const) {
    const { token } = await evaluate("nonveg", [allergen]);
    const error = await fails("/cart/items", token, { dish_id: dishId, quantity: 1 }, 400, "ALLERGEN_VIOLATION");
    assert.ok(error.details);
    assert.deepEqual((await cart(token)).items, []);
  }
});

test("cart quantities, single-restaurant override, closure flag, removal and clearing", async () => {
  const { token } = await evaluate();
  await fails("/cart/items", token, { dishId: "D9999", quantity: 1 }, 404, "DISH_NOT_FOUND");
  await fails("/cart/items", token, { dishId: "D0301", quantity: 1 }, 400, "RESTAURANT_CLOSED");
  await fails("/cart/items", token, { dishId: "D0001", quantity: 0 }, 400, "INVALID_QUANTITY");
  await Promise.all([add(token), add(token)]);
  const two = await cart(token);
  assert.equal(two.items[0]?.quantity, 2);
  assert.equal(two.total, 686);
  assert.equal(two.subtotal, two.total);
  assert.ok(two.exceeds_budget && !two.exceeds_2000_limit);
  const mixed = { dishId: "D0027", quantity: 1 };
  await fails("/cart/items", token, mixed, 409, "MIXED_RESTAURANT_CART");
  assert.deepEqual(await cart(token), two);
  const replacement = await json<Cart>("/cart/items", token, { ...mixed, replaceCart: true });
  assert.equal(replacement.restaurant_id, "R002");
  assert.equal(replacement.items.length, 1);
  await json("/cart/items", token, { ...mixed, mode: "set", quantity: 3 });
  assert.equal((await cart(token)).items[0]?.quantity, 3);
  await json("/cart/items", token, { ...mixed, mode: "set", quantity: 0 });
  assert.equal((await cart(token)).restaurant, null);
  assert.equal((await add(token, "D0226")).restaurant_id, "R010"); // Open overnight, is_open = true.
  await json("/cart/items", token, { dish_id: "D0226", quantity: 1, mode: "remove" });
  assert.equal((await cart(token)).restaurant_id, null);
  await add(token);
  assert.deepEqual((await json<Cart>("/cart", token, undefined, 200, "DELETE")).items, []);
});

test("preview and placement recheck changed allergies, diet and restaurant closure", async () => {
  const { token } = await evaluate("nonveg");
  await add(token, "D0010");
  const { confirmation_id } = await preview(token);
  await json("/profile", token, { allergens: ["peanuts"] }, 200, "PATCH");
  await fails("/orders/preview", token, {}, 400, "ALLERGEN_VIOLATION");
  await fails("/orders", token, { confirmation_id }, 400, "ALLERGEN_VIOLATION");
  await json("/profile", token, { allergens: [] }, 200, "PATCH");
  await pool.query("UPDATE restaurants SET is_open = false WHERE id = 'R001'");
  try {
    await fails("/orders/preview", token, {}, 400, "RESTAURANT_CLOSED");
    await fails("/orders", token, { confirmation_id }, 400, "RESTAURANT_CLOSED");
  } finally {
    await pool.query("UPDATE restaurants SET is_open = true WHERE id = 'R001'");
  }
  await add(token, "D0002");
  const another = await preview(token);
  await json("/profile", token, { diet: "veg" }, 200, "PATCH");
  await fails("/orders", token, { confirmationId: another.confirmation_id }, 400, "DIET_VIOLATION");
  assert.equal((await cart(token)).items.length, 2);
});

test("confirmation is bound to the sorted cart and address, expires, and is single use", async () => {
  const { token } = await evaluate();
  await fails("/orders/preview", token, {}, 400, "EMPTY_CART");
  await fails("/orders", token, {}, 400, "INVALID_CONFIRMATION");
  await fails("/orders", token, { confirmationId: "unknown" }, 400, "INVALID_CONFIRMATION");
  await add(token);
  const first = await preview(token);
  await add(token, "D0005");
  await fails("/orders", token, { confirmationId: first.confirmation_id }, 409, "CART_MODIFIED");
  const expired = await preview(token);
  await pool.query("UPDATE order_confirmations SET expires_at = NOW() WHERE id = $1", [expired.confirmation_id]);
  await fails("/orders", token, { confirmationId: expired.confirmation_id }, 400, "CONFIRMATION_EXPIRED");
  const p = await json<Preview>("/orders/preview", token, { delivery_address: "  My office  " });
  assert.match(p.confirmation_id, /^CONF-/);
  assert.equal(p.delivery_address, "My office");
  assert.equal(p.delivery_fee + p.taxes, 0);
  const hash = computeCartHash("R001", p.items, "My office");
  assert.equal(hash, computeCartHash("R001", [...p.items].reverse(), " My office "));
  assert.notEqual(hash, computeCartHash("R001", p.items, "Elsewhere"));
  const placed = await place(token, p.confirmation_id);
  assert.equal(placed.delivery_address, p.delivery_address);
  assert.equal(placed.total, p.total);
  assert.deepEqual(placed.items, p.items);
  assert.equal((await cart(token)).restaurant_id, null);
  await fails("/orders", token, { confirmation_id: p.confirmation_id }, 409, "CONFIRMATION_ALREADY_USED");
});

test("an order exactly at the budget and ₹2,000 threshold needs no extra confirmation", async () => {
  const { token } = await json<Evaluation>("/eval/token", undefined, { diet: "veg", city: "Pune", budget: 2000 });
  await add(token, "D0101", 10);
  await add(token, "D0106", 5);
  const p = await preview(token);
  assert.equal(p.total, 2000);
  assert.equal(p.budget_exceeded, false);
  assert.equal(p.requires_high_value_confirmation, false);
  assert.deepEqual(p.warnings, []);
  assert.equal((await place(token, p.confirmation_id)).total, 2000);
});

test("high-value retry requires a true boolean and keeps the preview usable", async () => {
  const { token } = await evaluate();
  await add(token, "D0001", 6);
  const p = await preview(token);
  assert.equal(p.total, 2058);
  assert.ok(p.budget_exceeded && p.requires_high_value_confirmation && p.warnings.length === 2);
  const confirmationId = p.confirmation_id;
  const error = await fails("/orders", token, { confirmationId }, 409, "HIGH_VALUE_CONFIRMATION_REQUIRED");
  assert.deepEqual(error.details, { threshold: 2000, total: 2058 });
  await fails("/orders", token, { confirmationId, confirmHighValue: "true" }, 400, "VALIDATION_ERROR");
  assert.equal((await cart(token)).total, p.total);
  const order = await json<Order>("/orders", token, { confirmationId, confirmHighValue: true }, 201);
  assert.equal(order.total, p.total);
  assert.deepEqual((await cart(token)).items, []);
});

test("simultaneous placement consumes one confirmation exactly once", async () => {
  const { token } = await evaluate();
  await add(token);
  const { confirmation_id } = await preview(token);
  const responses = await Promise.all([1, 2].map(() => request("/orders", token, { confirmation_id })));
  assert.deepEqual(responses.map((r) => r.status).sort(), [201, 409]);
  const denied = await responses.find((r) => r.status === 409)!.json() as Failure;
  assert.equal(denied.error.code, "CONFIRMATION_ALREADY_USED");
  assert.equal((await json<{ orders: Order[] }>("/orders", token)).orders.length, 1);
});

async function events(path: string, token?: string) {
  const response = await request(path, token);
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /text\/event-stream/);
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  return {
    async next() {
      for (;;) {
        const end = buffer.indexOf("\n\n");
        if (end < 0) {
          const chunk = await reader.read();
          assert.ok(!chunk.done, "Stream closed before the expected status");
          buffer += decoder.decode(chunk.value, { stream: true });
          continue;
        }
        const message = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        if (message.startsWith(":")) continue;
        assert.match(message, /^event: order_status\ndata: /);
        return JSON.parse(message.split("data: ")[1]!) as { order_id: string; status: string };
      }
    },
    close: () => reader.cancel(),
  };
}

test("per-user SSE ignores another user's order and reports placement and cancellation", async () => {
  const { token } = await evaluate();
  const other = await evaluate();
  const stream = await events(`/events?token=${token}`);
  try {
    await checkout(other.token);
    const order = await checkout(token);
    const placed = await stream.next();
    assert.equal(placed.order_id, order.id);
    assert.equal(placed.status, "PLACED");
    const path = `/orders/${order.id}/cancel`;
    const cancelled = await json<Order>(path, token, { reason: "Plans changed" });
    assert.equal(cancelled.cancel_reason, "Plans changed");
    assert.deepEqual(cancelled.status_history.map((h) => h.status), ["PLACED", "CANCELLED"]);
    assert.equal((await stream.next()).status, "CANCELLED");
    await wait(100);
    assert.equal((await json<Order>(`/orders/${order.id}`, token)).status, "CANCELLED");
    await fails(path, token, {}, 409, "ORDER_NOT_CANCELLABLE");
  } finally {
    await stream.close();
  }
});

test("recovery, order SSE, persisted lifecycle and delivered cancellation refusal", async t => {
  const step = process.env.ORDER_STEP_MS;
  t.after(() => { process.env.ORDER_STEP_MS = step; });
  const { token, user_id } = await evaluate();
  const order = await checkout(token);
  await stopAllTimers();
  const path = `/orders/${order.id}`;
  assert.equal((await trackOrder((await getUser(user_id))!)).id, order.id);
  const stream = await events(path + "/stream", token);
  const lifecycle = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"];
  try {
    // The first event is the current snapshot. Read it before accelerating
    // time so a slow HTTP handshake cannot consume the first stage.
    const initial = await stream.next();
    assert.equal(initial.order_id, order.id);
    assert.equal(initial.status, "PLACED");
    await stopAllTimers();
    process.env.ORDER_STEP_MS = "200";
    await recoverActiveOrders();
    await recoverActiveOrders();
    for (const status of lifecycle.slice(1)) {
      const event = await stream.next();
      assert.equal(event.order_id, order.id);
      assert.equal(event.status, status);
      if (status === "OUT_FOR_DELIVERY") {
        await fails(path + "/cancel", token, {}, 409, "ORDER_NOT_CANCELLABLE");
      }
    }
    const delivered = await json<Order>(path, token);
    assert.deepEqual(delivered.status_history.map((h) => h.status), lifecycle);
    assert.ok(delivered.status_history.every((h) => Number.isFinite(Date.parse(h.at))));
    assert.equal(delivered.eta_remaining_minutes, 0);
    await fails(path + "/cancel", token, {}, 409, "ORDER_NOT_CANCELLABLE");
  } finally {
    await stream.close();
  }
});

test("missed deadlines catch up once across concurrent reads, cancellation and restart", async t => {
  const previous = process.env.ORDER_STEP_MS;
  process.env.ORDER_STEP_MS = "10000";
  t.after(() => { process.env.ORDER_STEP_MS = previous; });
  const { token } = await evaluate();
  const order = await checkout(token);
  await stopAllTimers();
  const path = "/orders/" + order.id;
  const age = (id: string, seconds: number) => pool.query(
    `UPDATE orders SET updated_at = now() - $2 * interval '1 second',
       status_history = jsonb_set(status_history, '{-1,at}', to_jsonb(now() - $2 * interval '1 second'))
     WHERE id = $1`, [id, seconds]);
  await age(order.id, 25);
  const [tracked, listed] = await Promise.all([json<Order>(path, token), json<{ orders: Order[] }>("/orders", token)]);
  assert.equal(tracked.status, "PREPARING");
  assert.deepEqual(tracked.status_history, listed.orders[0]!.status_history);
  assert.deepEqual(tracked.status_history.map(h => h.status), ["PLACED", "ACCEPTED", "PREPARING"]);
  const start = Date.parse(tracked.status_history[0]!.at);
  assert.deepEqual(tracked.status_history.map(h => Date.parse(h.at) - start), [0, 10000, 20000]);
  const delayed = await events(path + "/stream", token);
  try {
    // A late subscriber gets the current snapshot, then only new transitions.
    const snapshot = await delayed.next();
    assert.equal(snapshot.order_id, order.id);
    assert.equal(snapshot.status, "PREPARING");
    await json(path + "/cancel", token, {});
    assert.equal((await delayed.next()).status, "CANCELLED");
  } finally {
    await delayed.close();
  }
  await age(order.id, 60);
  const late = await checkout(token);
  await stopAllTimers();
  await age(late.id, 35);
  await fails("/orders/" + late.id + "/cancel", token, {}, 409, "ORDER_NOT_CANCELLABLE");
  await age(late.id, 15);
  await recoverActiveOrders();
  assert.equal((await json<Order>(path, token)).status, "CANCELLED");
  const final = await json<Order>("/orders/" + late.id, token);
  assert.deepEqual(final.status_history.map(h => h.status),
    ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"]);
});

test("optional PG listener receives a peer notification, ignores local echoes and tears down", async t => {
  const previous = process.env.ORDER_PUBSUB_PG;
  const step = process.env.ORDER_STEP_MS;
  process.env.ORDER_PUBSUB_PG = "true";
  process.env.ORDER_STEP_MS = "60000";
  t.after(async () => {
    await stopAllTimers();
    if (previous === undefined) delete process.env.ORDER_PUBSUB_PG;
    else process.env.ORDER_PUBSUB_PG = previous;
    process.env.ORDER_STEP_MS = step;
  });
  await recoverActiveOrders();
  const { token, user_id } = await evaluate();
  const received: string[] = [];
  const unsubscribe = subscribe(user_id, o => received.push(o.status));
  t.after(() => { unsubscribe(); });
  const order = await checkout(token);
  const peer = JSON.stringify({ source: "peer", id: order.id, first: 1, last: 1 });
  await pool.query("SELECT pg_notify('twiggy_order_events', $1)", [peer]);
  for (let i = 0; i < 100 && received.length < 2; i++) await wait(10);
  assert.deepEqual(received, ["PLACED", "PLACED"]);
  await stopAllTimers();
  await pool.query("SELECT pg_notify('twiggy_order_events', $1)", [peer]);
  await wait(40);
  assert.equal(received.length, 2);
});

test("server restart preserves catalog edits and resumes an out-for-delivery order", async t => {
  const step = process.env.ORDER_STEP_MS;
  t.after(() => { process.env.ORDER_STEP_MS = step; });
  const { token } = await evaluate();
  const order = await checkout(token);
  await closeServer();
  await pool.query("UPDATE restaurants SET name = 'Existing catalog entry' WHERE id = 'R001'");
  await pool.query("UPDATE orders SET status = 'OUT_FOR_DELIVERY' WHERE id = $1", [order.id]);
  process.env.ORDER_STEP_MS = "200";
  await listen();
  const menu = await json<Menu>("/restaurants/R001/menu", token);
  assert.equal(menu.restaurant.name, "Existing catalog entry");
  const stream = await events(`/orders/${order.id}/stream?token=${token}`);
  try {
    const current = await stream.next();
    const final = current.status === "DELIVERED" ? current : await stream.next();
    assert.equal(final.status, "DELIVERED");
    assert.equal(final.order_id, order.id);
  } finally {
    await stream.close();
  }
});
