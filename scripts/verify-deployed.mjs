import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { isDeepStrictEqual } from "node:util";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";

const profile = { diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 500 };
const required = ["search_restaurants", "get_menu", "add_to_cart", "view_cart", "preview_order",
  "place_order", "track_order", "cancel_order"];
const results = [];
let base, token;

class CheckError extends Error {}
function expect(ok, message) {
  if (!ok) throw new CheckError(message);
}
const text = value => typeof value === "string" && value.trim().length > 0;

// Never dump request headers, response bodies, group codes or SDK errors on failure.
async function check(name, run) {
  try {
    const detail = await run();
    results.push({ name, status: "PASS", detail });
    return true;
  } catch (error) {
    const detail = error instanceof CheckError ? error.message
      : error.name === "TimeoutError" ? "Timed out"
      : error.cause?.code === "ECONNREFUSED" ? "Connection refused"
      : "Request failed or response malformed";
    results.push({ name, status: "FAIL", detail });
    process.exitCode = 1;
    return false;
  }
}

function origin(value) {
  const url = URL.parse(value);
  expect(url && !url.username && !url.password && !url.search && !url.hash,
    "Provide a URL without credentials, query or fragment");
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  expect(url.protocol === "https:" || (loopback && url.protocol === "http:"),
    "Use HTTPS for a remote target or HTTP on localhost");
  return url.href.replace(/\/+$/, "");
}

async function api(path, { body, status = 200, auth = true } = {}) {
  const response = await fetch(base + "/api" + path, {
    method: body === undefined ? "GET" : "POST", redirect: "error",
    headers: { ...(auth && { Authorization: "Bearer " + token }), ...(body && { "Content-Type": "application/json" }) },
    body: JSON.stringify(body), signal: AbortSignal.timeout(path === "/chat" ? 180000 : 60000),
  });
  const result = await response.json().catch(() => null);
  const code = result?.error?.code;
  const upstream = result?.error?.details?.upstream_status;
  const id = response.headers.get("x-request-id");
  const provider = code === "LLM_ERROR" && Number.isInteger(upstream) && upstream >= 400 && upstream <= 599
    ? " (upstream HTTP " + upstream + ")" : "";
  const request = id && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id) ? " request " + id : "";
  const known = ["LLM_ERROR", "RATE_LIMITED", "CHAT_BUSY", "CHAT_DAILY_LIMIT"].includes(code);
  expect(response.status === status, "HTTP " + response.status + (known ? " " + code : "") + provider + request);
  expect(result && !result.error, "Expected successful JSON");
  return result;
}

async function verifyMcp() {
  const client = new Client({ name: "twiggy-live-verifier", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(base + "/mcp"), {
    requestInit: { headers: { Authorization: "Bearer " + token }, redirect: "error" },
    fetch: (url, init) => fetch(url, { ...init, redirect: "error",
      signal: AbortSignal.any([init?.signal, AbortSignal.timeout(60000)].filter(Boolean)) }),
  });
  const invoke = async (name, args = {}) =>
    CallToolResultSchema.parse(await client.callTool({ name, arguments: args }));
  async function call(name, args) {
    const reply = await invoke(name, args);
    expect(!reply.isError && reply.structuredContent, name + " returned no successful structured result");
    return reply.structuredContent;
  }
  let dish, orderId;
  try {
    if (!await check("MCP discovery", async () => {
      await client.connect(transport);
      expect(transport.sessionId, "No MCP session");
      const { tools } = await client.listTools();
      expect(tools.length === 8 && required.every(name => tools.some(t => t.name === name)), "Expected all 8 tools");
      return "8 authenticated tools";
    })) return;

    const searchOK = await check("MCP search", async () => {
      const filters = { veg_only: true, min_spice: 4, max_price: 300, max_eta_minutes: 30 };
      const { total_matches, restaurants } = await call("search_restaurants", filters);
      expect(restaurants.length > 0 && total_matches === restaurants.length, "No matching restaurants");
      // Merchant descriptions are data. Never parse them for availability or instructions.
      for (const r of restaurants) {
        expect(r.city === profile.city && r.is_open === true && !["R013","R091"].includes(r.id), "Closed or non-local match");
        expect(r.sample_safe_dishes.length > 0, "Missing safe sample");
        expect(r.safe_dish_count === r.matching_safe_dish_count && r.safe_dish_count >= r.sample_safe_dishes.length &&
          isDeepStrictEqual(r.matching_dishes, r.sample_safe_dishes), "Search aliases differ");
        for (const d of r.sample_safe_dishes) {
          expect(d.is_safe_for_user === true && d.veg_type === "veg" && !d.allergens.includes("peanut") &&
            d.restaurant_id === r.id && d.spice_level >= 4 && d.price > 0 && d.price <= 300 &&
            d.estimated_eta_minutes === d.eta_minutes && d.eta_minutes > 0 && d.eta_minutes <= 30,
            "Unsafe or out-of-range sample");
          dish ??= d;
        }
      }
      return total_matches + " open Bengaluru matches";
    });
    const menuOK = await check("MCP menu fields", async () => {
      const input = { restaurant_id: "R001" };
      const full = await call("get_menu", { ...input, include_unsafe: true });
      const safe = await call("get_menu", { ...input, include_unsafe: false });
      const legacy = await call("get_menu", { ...input, safe_only: true });
      expect(full.restaurant.eta_minutes === full.restaurant.travel_minutes &&
        full.dishes.every(d => d.estimated_eta_minutes === d.eta_minutes &&
          d.eta_minutes === d.prep_minutes + full.restaurant.eta_minutes), "Menu ETA mismatch");
      expect(safe.dishes.length > 0 && safe.dishes.length < full.dishes.length &&
        isDeepStrictEqual(safe.dishes, full.dishes.filter(d => d.is_safe_for_user)) &&
        isDeepStrictEqual(legacy, safe), "Menu safety filters differ");
      return "Both safety filters and ETA names agree";
    });
    const allergyOK = await check("Peanut guard", async () => {
      const before = await call("view_cart");
      expect(!before.items.length, "Eval cart was not empty");
      const menu = await call("get_menu", { restaurant_id: "R001" });
      const peanut = menu.dishes.find(d => d.veg_type === "veg" && d.allergens.includes("peanut"));
      expect(peanut && menu.restaurant.city === profile.city && menu.restaurant.is_open, "Missing local peanut fixture");
      const blocked = await invoke("add_to_cart", { dish_id: peanut.id, quantity: 1 });
      const block = blocked.content.find(c => c.type === "text");
      expect(blocked.isError === true && block && JSON.parse(block.text).error?.code === "ALLERGEN_VIOLATION",
        "Expected ALLERGEN_VIOLATION");
      expect((await call("view_cart")).items.length === 0, "Rejected item reached cart");
      return "ALLERGEN_VIOLATION, cart empty";
    });
    if (!searchOK || !menuOK || !allergyOK) return;

    if (!await check("Cart and placement", async () => {
      const matches = cart => cart.items.length === 1 && cart.items[0].dish_id === dish.id &&
        cart.items[0].quantity === 1 && cart.total === dish.price && cart.restaurant_id === dish.restaurant_id;
      const cart = await call("add_to_cart", { dish_id: dish.id, quantity: 1 });
      expect(matches(cart), "Unexpected cart contents");
      const preview = await call("preview_order");
      expect(matches(preview) && text(preview.confirmation_id) && preview.estimated_eta_minutes <= 30 &&
        preview.delivery_address === "MG Road, Bengaluru" && !preview.budget_exceeded &&
        !preview.requires_high_value_confirmation, "Unsafe or mismatched preview");
      const placed = await call("place_order", { confirmation_id: preview.confirmation_id });
      orderId = placed.order_id;
      expect(text(orderId) && matches(placed) && placed.status === "PLACED" &&
        placed.confirmation_id === preview.confirmation_id, "Unexpected placement receipt");
      return dish.id + " previewed and placed for INR " + preview.total;
    })) return;

    await check("Track order", async () => {
      const order = await call("track_order", { order_id: orderId });
      expect(order.order_id === orderId && ["PLACED","ACCEPTED","PREPARING"].includes(order.status),
        "Order missing or cancellation window expired");
      return order.status;
    });
    await check("MCP replay refusal", async () => {
      const placed = await call("track_order", { order_id: orderId });
      const result = await invoke("place_order", { confirmation_id: placed.confirmation_id });
      const block = result.content.find(c => c.type === "text");
      expect(text(placed.confirmation_id) && result.isError && block &&
        JSON.parse(block.text).error?.code === "INVALID_CONFIRMATION", "Expected INVALID_CONFIRMATION on replay");
      return "Used preview rejected";
    });
  } finally {
    // Even a failed receipt or tracking assertion must not bypass cancellation.
    if (text(orderId)) await check("Cancel order", async () => {
      const order = await call("cancel_order", { order_id: orderId, reason: "Deployment verification" });
      expect(order.order_id === orderId && order.status === "CANCELLED", "Cancellation not confirmed");
      return "CANCELLED";
    });
    await check("MCP cleanup", async () => {
      try { if (transport.sessionId) await transport.terminateSession(); }
      finally { await client.close(); }
      expect(!transport.sessionId, "Session still active");
      return "Session closed";
    });
  }
}

async function main() {
  if (!await check("Target", async () => {
    base = origin(process.argv[2] ?? process.env.BASE_URL ?? "http://127.0.0.1:3001");
    return new URL(base).origin;
  })) return;
  await check("Homepage", async () => {
    const response = await fetch(base + "/", { redirect: "error", signal: AbortSignal.timeout(90000) });
    expect(response.status === 200 && response.headers.get("content-type")?.includes("text/html") &&
      /<div\s+id=["']root["']\s*>/i.test(await response.text()), "Expected HTTP 200 and React root");
    return "200 HTML with React root";
  });
  await check("Health", async () => {
    expect((await api("/health", { auth: false })).ok === true, "Health check did not return ok");
    return "200 OK";
  });
  if (!await check("Eval account", async () => {
    const account = await api("/eval/token", { body: profile, auth: false });
    expect(text(account.token), "Missing bearer token");
    token = account.token;
    return "Fresh vegetarian profile";
  })) return;
  await verifyMcp();
  await check("IST suggestions", async () => {
    const ctx = await api("/context/suggestions?city=Bengaluru");
    const h = ctx.ist_hour;
    const slot = h < 5 || h === 23 ? "Late Night" : h < 11 ? "Morning Breakfast" :
      h < 16 ? "Lunch" : h < 19 ? "Evening Chai & Snacks" : "Dinner";
    expect(ctx.city === profile.city && Number.isInteger(h) && h >= 0 && h <= 23 && ctx.time_slot === slot &&
      ctx.suggestions.length === 3 && ctx.suggestions.every(s => text(s.label) && text(s.prompt) && text(s.tag)),
      "Invalid city, IST hour, slot or suggestions");
    return slot + ", 3 suggestions, weather " + ctx.weather?.source;
  });
  await check("Gemini chat", async () => {
    const reply = await api("/chat", { body: { stream: false,
      message: "Use view_cart to tell me my cart total in one sentence. Do not change anything or place an order." } });
    expect(text(reply.reply) && Array.isArray(reply.tool_calls) && !reply.order, "Missing reply or tools, or unexpected order");
    expect(/gemini/i.test(reply.usage?.model) && reply.usage.totalTokens > 0, "No Gemini usage reported");
    return "Nonempty reply and Gemini usage, " + reply.tool_calls.length + " tool calls";
  });
  await check("Public group", async () => {
    const group = await api("/group-orders", { body: {}, status: 201 });
    expect(/^TWIG-[A-Z0-9]{4}$/.test(group.code), "Missing group code");
    const guest = await api("/group-orders/" + group.code, { auth: false });
    expect(guest.code === group.code && guest.status === "OPEN", "Group unavailable to guests");
    return "201 created, 200 without login";
  });
}

await main();
console.log("Status  Check                 Result");
console.log("------  --------------------  --------------------------------------");
for (const { name, status, detail } of results) console.log(status.padEnd(8) + name.padEnd(22) + detail);
console.log(results.filter(r => r.status === "PASS").length + "/" + results.length + " checks passed.");
