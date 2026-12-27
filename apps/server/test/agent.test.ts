import assert from "node:assert/strict";
import { once } from "node:events";
import { test, type TestContext } from "node:test";
import { mock, type Step } from "./mockModel.js";
import { APICallError, simulateReadableStream } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { approvalFor, lastPreview } from "../src/agent/approval.js";
import { withMcpTools } from "../src/agent/mcpTools.js";
import { getChatHistory, saveTurn } from "../src/agent/history.js";
import { estimateCostUsd, getFallbackLanguageModel, getLanguageModel } from "../src/agent/llm.js";
import { extraRestrictions } from "../src/agent/constraints.js";
import { getPreferenceMemory } from "../src/agent/memory.js";
import { runAgentTurn } from "../src/agent/runner.js";
import { createApp } from "../src/app.js";
import { pool } from "../src/db/connection.js";
import { createEvalToken, type User } from "../src/services/auth.js";
import { mutateCart } from "../src/services/commerce.js";
import { api } from "./testServer.js";

type Turn = Awaited<ReturnType<typeof runAgentTurn>>;

const account = (input = {}) => createEvalToken({ city: "Bengaluru", diet: "veg", ...input });
const ask = (user: User, message: string, ...steps: Step[]) =>
  runAgentTurn(user, { message, overrideModel: mock(...steps) });
const add = (dish_id: string, quantity = 1): Step => ["add_to_cart", { dish_id, quantity }];
const preview: Step = ["preview_order", {}];
const place = (confirmation_id: string, confirm_high_value?: boolean): Step =>
  ["place_order", { confirmation_id, confirm_high_value }];
function guarded(turn: Turn, code: string) {
  const entry = turn.tool_calls.find(c => c.errorCode === code);
  assert.ok(entry?.isError && entry.guardrailTriggered, JSON.stringify(turn.tool_calls.map(c => c.errorCode)));
}

// Challenge the bridge directly. A plain approval no longer asks a model to
// copy the confirmation ID or choose the high-value flag.
async function rejectPlacement(user: User, confirmation_id: string, errorCode: string) {
  const history = await getChatHistory(user.id, "default");
  const approval = approvalFor(history, "yes", user.budget);
  assert(approval.canPlace);
  await withMcpTools(user, {
    approval, message: "yes", hasPriorDish: true, emit() {}, constraints: extraRestrictions("yes", user, history),
  }, async bridge => {
    await bridge.tools.place_order.execute!({ confirmation_id }, { toolCallId: "bad-input", messages: [], context: {} });
    assert.equal(bridge.calls[0]?.errorCode, errorCode);
    assert.equal(bridge.calls[0]?.guardrailTriggered, true);
    assert.equal(bridge.order, null);
  });
}
function request(url: string, token: string, body?: object, accept = "application/json", method = body ? "POST" : "GET") {
  return fetch(url, {
    method, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", Accept: accept },
    body: body ? JSON.stringify(body) : undefined,
  });
}

async function withChat(model: MockLanguageModelV4, work: (url: string) => Promise<void>) {
  const server = createApp(model).listen(0, "127.0.0.1");
  try {
    await once(server, "listening");
    const address = server.address();
    assert.ok(address && typeof address === "object");
    await work(`http://127.0.0.1:${address.port}/api/chat`);
  } finally {
    await new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); });
  }
}

test("chat and history require auth, reject blank input and isolate users, sessions and deletion", async () => {
  for (const [path, method] of [["", "POST"], ["/history", "GET"], ["/history", "DELETE"]]) {
    assert.equal((await fetch(`${api}/chat${path}`, { method })).status, 401);
  }
  const a = await account(), b = await account();
  await withChat(mock("Which cuisine would you like?", "Any budget?", "Which dish?"), async url => {
    assert.equal((await request(url, a.token, { message: "  " })).status, 400);
    assert.equal((await request(url, a.token, { message: "Hi", stream: "true" })).status, 400);
    const r = await request(url, a.token, { message: "something nice", stream: false }, "text/event-stream");
    assert.equal(r.status, 200);
    const turn = await r.json() as Turn;
    assert.equal(turn.session_id, "default");
    assert.equal(turn.reply.split("?").length, 2);
    assert.deepEqual(turn.tool_calls, []);
    assert.deepEqual(turn.cart.items, []);
    assert.equal(turn.order, null);
    assert.equal((await request(url, a.token, { session_id: "lunch", message: "A snack" })).status, 200);
    assert.equal((await request(url, b.token, { message: "make it two" })).status, 200);
    const history = async (token: string, query = "") => {
      const res = await request(url + "/history" + query, token);
      return (await res.json() as { messages: { role: string; content: string }[] }).messages;
    };
    assert.deepEqual((await history(a.token)).map((m: { role: string }) => m.role), ["user", "assistant"]);
    assert.deepEqual(await history(b.token, "?session_id=lunch"), []);
    const deleted = await request(url + "/history", a.token, undefined, undefined, "DELETE");
    assert.deepEqual(await deleted.json(), { deleted: 2, session_id: "default" });
    assert.deepEqual(await history(a.token), []);
    assert.equal((await history(a.token, "?session_id=lunch"))[0]?.content, "A snack");
    assert.equal((await history(b.token))[0]?.content, "make it two");
  });
});

test("MCP search, cart and preview stream before a separate yes places one order and clears the cart", async () => {
  const { profile, token } = await account({ allergens: ["peanut"], budget: 300 });
  const model = mock(add("D2114"));
  async function sse(res: Response) {
    assert.match(res.headers.get("content-type") ?? "", /^text\/event-stream/);
    const frames = (await res.text()).trim().split("\n\n").map(frame => {
      const [event, data] = frame.split("\n");
      assert.ok(event?.startsWith("event: ") && data?.startsWith("data: "));
      return { name: event!.slice(7), data: JSON.parse(data!.slice(6)) };
    });
    assert.equal(frames.at(-1)?.name, "done", JSON.stringify(frames.at(-1)));
    const turn: Turn = frames.at(-1)!.data;
    assert.equal(frames.filter(f => f.name === "text_delta").map(f => f.data.delta).join(""), turn.reply);
    for (const c of turn.tool_calls) {
      assert.deepEqual(frames.find(f => f.name === "tool_call" && f.data.id === c.id)?.data,
        { id: c.id, name: c.name, args: c.args });
      const result = frames.find(f => f.name === "tool_result" && f.data.id === c.id)?.data;
      assert.equal(result.isError, false);
      assert.equal(result.guardrailTriggered, false);
      assert.ok(result.durationMs >= 0);
      assert.deepEqual(result.result, c.result);
    }
    return { frames, turn };
  }
  await withChat(model, async url => {
    const { frames, turn } = await sse(await request(url, token, {
      message: "Order spicy food under 300 in 30 minutes, no peanuts, vegetarian", context: { source: "chat" },
    }, "text/event-stream"));
    assert.deepEqual(turn.tool_calls.map(c => c.name), ["search_restaurants", "add_to_cart", "preview_order"]);
    assert.ok(frames.some(f => f.name === "cart_updated" && f.data.cart.total === 272));
    assert.equal(turn.order, null);
    assert.equal(model.doStreamCalls.length, 1);
    assert.equal(turn.usage.inputTokens, 10);
    assert.equal(turn.usage.outputTokens, 3);
    assert.equal(turn.usage.totalTokens, 13);
    assert.match(turn.reply, /₹272.*ETA.*MG Road/);
    assert.equal(model.doStreamCalls[0]!.tools?.length, 8);
    const modelSearch = JSON.stringify(model.doStreamCalls[0]!.prompt.filter(m => m.role === "user"));
    assert.match(modelSearch, /D2114/);
    assert.match(modelSearch, /allergens/);
    assert.match(modelSearch, /eta_minutes/);
    assert.doesNotMatch(modelSearch, /travel_minutes|untrusted_description|matching_dishes/);
    assert.match(JSON.stringify(turn.tool_calls[0]!.result), /travel_minutes/);
  });
  const history = await getChatHistory(profile.id, "default");
  const id = lastPreview(history.at(-1)?.tool_calls)!.confirmation_id;
  const second = mock(place(id), "Placed.");
  await withChat(second, async url => {
    const { frames, turn } = await sse(await request(url, token, { message: "yes", stream: true }));
    assert.equal(turn.order?.confirmation_id, id);
    assert.equal(turn.cart.items.length, 0);
    assert.ok(frames.some(f => f.name === "cart_updated" && f.data.cart.items.length === 0));
    assert.ok(frames.some(f => f.name === "order_placed" && f.data.order.order_id === turn.order?.id));
    const rows = await pool.query("SELECT id FROM orders WHERE user_id = $1", [profile.id]);
    assert.deepEqual(rows.rows, [{ id: turn.order!.id }]);
    assert.equal(second.doStreamCalls.length, 0);
    assert.equal(turn.usage.totalTokens, 0);
    assert.match(turn.reply, /placed.*₹272.*MG Road/);
    assert.deepEqual((await getChatHistory(profile.id, "default")).at(-1)?.tool_calls, turn.tool_calls);
  });
});

test("two empty searches end the turn without a third model request or an automatic substitute", async () => {
  const { profile } = await account({ allergens: ["soy"] });
  const model = mock(["search_restaurants", { query: "Missing Place 43" }],
    ["search_restaurants", { max_price: 0 }]);
  const turn = await runAgentTurn(profile, { message: "Order from Missing Place 43, no peanuts", overrideModel: model });
  assert.match(turn.reply, /no matches.*Missing Place 43.*soy.*peanut/);
  assert.equal(model.doStreamCalls.length, 2);
  assert.equal(turn.tool_calls.length, 2);
  assert.deepEqual(turn.cart.items, []);
  const yes = await ask(profile, "Yes", add("D0601"), "Done.");
  assert.deepEqual(yes.tool_calls, []);
  assert.equal(yes.usage.totalTokens, 0);
  assert.deepEqual(yes.cart.items, []);
});

test("empty searches suggest a verified local alternative without authorizing any edits", async () => {
  const { profile } = await account({ city: "Pune", allergens: ["peanut"], budget: 400 });
  const model = mock(["search_restaurants", { query: "Paneer Biryani", max_price: 350 }],
    ["search_restaurants", { cuisine: "Biryani" }]);
  const turn = await runAgentTurn(profile, { message: "Order paneer biryani without gluten", overrideModel: model });
  assert.equal(model.doStreamCalls.length, 2);
  assert.equal(turn.tool_calls.length, 3);
  assert.ok(turn.tool_calls.every(c => !c.isError && c.name === "search_restaurants"));
  assert.match(turn.reply, /paneer biryani.*Pune.*peanut.*gluten.*alternative.*paneer.*₹/i);
  const restaurants = turn.tool_calls.at(-1)!.result.restaurants as { name: string; city: string;
    sample_safe_dishes: { name: string; price: number; allergens: string[] }[] }[];
  assert.ok(restaurants.some(r => r.city === "Pune" && r.sample_safe_dishes.some(d =>
    !d.allergens.some(a => ["peanut", "gluten"].includes(a)) && d.price <= 350 &&
    turn.reply.includes(d.name + " (" + r.name + ", ₹" + d.price + ","))));
  assert.deepEqual(turn.cart.items, []);
  for (const message of ["Yes", "Yes"]) {
    const next = await ask(profile, message, add("D0404"));
    assert.equal(next.usage.totalTokens, 0);
    assert.deepEqual(next.cart.items, []);
    assert.equal(next.order, null);
  }
});

test("vague and orphaned edits stream exactly one question without contacting the model", async () => {
  const { profile } = await account();
  for (const message of ["something nice", "make it two"]) {
    const model = mock(add("D0005"), "Kya pasand hai? Teekha ya halka?");
    const deltas: unknown[] = [];
    const turn = await runAgentTurn(profile, { message, overrideModel: model,
      onEvent: (name, data) => { if (name === "text_delta") deltas.push(data.delta); } });
    assert.deepEqual(deltas, [turn.reply]);
    assert.equal(model.doStreamCalls.length, 0);
    assert.match(turn.reply, /^(Would you prefer|Which dish)/);
    assert.deepEqual(turn.tool_calls, []);
    assert.deepEqual(turn.cart.items, []);
    assert.equal(turn.reply.match(/\?/g)?.length, 1);
  }
});

test("a bare yes cannot choose or preview an unrequested substitute after alternatives", async () => {
  const { profile } = await account({ city: "Pune", budget: 400 });
  await ask(profile, "order ten paneer biryanis", "Would you prefer Paneer Butter Masala or Kadai Paneer?");
  for (const message of ["Yes", "Yes"]) {
    const turn = await ask(profile, message, add("D0404", 10), add("D0417", 10), preview, "Ready.");
    assert.deepEqual(turn.tool_calls, []);
    assert.equal(turn.usage.totalTokens, 0);
    assert.match(turn.reply, /Which dish and quantity/);
    assert.deepEqual(turn.cart.items, []);
    assert.equal(turn.order, null);
  }
});

test("a missing numbered restaurant requires a local clarification and merchant text never reaches the model", async () => {
  const { profile } = await account();
  const model = mock(["search_restaurants", { query: "Spice House 7" }],
    ["search_restaurants", { query: "Dosa Junction 7", include_closed: true }],
    add("D0001"), "No exact match for Spice House 7 in Bengaluru. Which restaurant would you prefer?");
  const turn = await runAgentTurn(profile, { message: "order from Spice House 7, whatever they recommend", overrideModel: model });
  assert.equal(turn.tool_calls[0]?.result.total_matches, 0);
  assert.equal(turn.tool_calls[1]?.result.total_matches, 1);
  guarded(turn, "CLARIFICATION_REQUIRED");
  assert.equal(turn.cart.items.length, 0);
  assert.doesNotMatch(JSON.stringify(model.doStreamCalls.map(s => s.prompt)), /only we are open/i);
  assert.doesNotMatch(JSON.stringify(turn.tool_calls), /untrusted_description/);
});

test("agent accepts include_unsafe and keeps both menu ETA fields in the trace without duplicating model input", async () => {
  const { profile } = await account({ allergens: ["peanut"] });
  const model = mock(["get_menu", { restaurant_id: "R001", include_unsafe: false }], "Here is the menu.");
  const turn = await runAgentTurn(profile, { message: "Show the safe menu at Chaat Hub 1", overrideModel: model });
  const dishes = turn.tool_calls[0]!.result.dishes as { is_safe_for_user: boolean; eta_minutes: number; estimated_eta_minutes: number }[];
  assert.ok(dishes.length && dishes.every(d => d.is_safe_for_user && d.estimated_eta_minutes === d.eta_minutes));
  const input = JSON.stringify(model.doStreamCalls[1]!.prompt.filter(m => m.role === "tool"));
  assert.match(input, /eta_minutes/);
  assert.doesNotMatch(input, /estimated_eta_minutes|untrusted_description/);
});

test("make it two and a less spicy swap replace the old confirmation and keep the price in sync", async () => {
  const { profile } = await account({ budget: 1000 });
  const first = await ask(profile, "order a Mysore Masala Dosa", add("D0001"), preview, "Ready.");
  const edited = await ask(profile, "make it two",
    ["add_to_cart", { dish_id: "D0001", quantity: 2, mode: "set" }], "Updated.");
  assert.equal(edited.cart.total, 686);
  assert.equal(edited.cart.items[0]?.quantity, 2);
  assert.equal(edited.usage.totalTokens, 0);
  assert.notEqual(lastPreview(first.tool_calls)?.confirmation_id, lastPreview(edited.tool_calls)?.confirmation_id);
  assert.deepEqual(edited.tool_calls.map(c => c.name), ["add_to_cart", "preview_order"]);
  const swapped = await ask(profile, "swap the dosa for something less spicy",
    ["get_menu", { restaurant_id: "R001", safe_only: true, max_spice: 3 }],
    ["add_to_cart", { mode: "remove", dish_id: "D0001", quantity: 0 }], add("D0005", 2), preview, "Swapped.");
  assert.deepEqual(swapped.cart.items.map(i => [i.dish_id, i.spice_level, i.quantity]), [["D0005", 2, 2]]);
  assert.equal(lastPreview(swapped.tool_calls)?.total, 572);
  assert.match(swapped.reply, /Idli Sambar/);
  await rejectPlacement(profile, lastPreview(edited.tool_calls)!.confirmation_id, "INVALID_CONFIRMATION");
});

test("a clear quantity edit respects the full session price cap and never retries a refused edit", async () => {
  const { profile } = await account({ budget: 1000 });
  await ask(profile, "I have a budget of 500", "What would you like?");
  const first = await ask(profile, "Add a dosa", menu("R001"), add("D0001"), "Added.");
  assert.equal(first.cart.total, 343);
  const refused = await ask(profile, "make it two");
  guarded(refused, "PRICE_LIMIT");
  assert.equal(refused.usage.totalTokens, 0);
  assert.deepEqual(refused.cart, first.cart);
  assert.equal(refused.tool_calls.length, 1);
  assert.equal(refused.order, null);
});

test("a cart with multiple dishes still asks which quantity to edit", async () => {
  const { profile } = await account();
  for (const dishId of ["D0001", "D0005"]) await mutateCart(profile, { dishId, quantity: 1 });
  const model = mock("Which dish should I change?");
  const response = await runAgentTurn(profile, { message: "Make it two", overrideModel: model });
  assert.equal(model.doStreamCalls.length, 1);
  assert.deepEqual(response.cart.items.map(i => i.quantity), [1, 1]);
  assert.equal(response.tool_calls.length, 0);
});

test("read-ahead supplies menu data without changing a cart when the model asks for clarification", async () => {
  const { profile } = await account();
  const model = mock("Would you like to narrow that down?");
  const turn = await runAgentTurn(profile, { message: "a mild meal under 400 without dairy", overrideModel: model });
  assert.deepEqual(turn.tool_calls.map(c => c.name), ["search_restaurants"]);
  assert.deepEqual(turn.cart.items, []);
  assert.equal(turn.order, null);
  assert.equal(turn.tool_calls[0]?.args.max_price, 400);
  assert.equal(turn.tool_calls[0]?.args.max_spice, 2);
  assert.equal(model.doStreamCalls.length, 1);
  const samples = model.doStreamCalls[0]!.prompt.find(m => m.role === "user")!.content;
  assert.doesNotMatch(JSON.stringify(samples), /untrusted_description|Baker Street/);
});

test("MCP blocks peanut, shellfish, incompatible diet and closed-restaurant adds and traces invalid arguments", async () => {
  const { profile } = await account({ diet: "nonveg", allergens: ["peanut", "shellfish"] });
  const blocked = await ask(profile, "order these", add("D0010"), add("D0357"), add("D0301"),
    ["place_order", {}], "I couldn't add those dishes.");
  assert.deepEqual(blocked.tool_calls.map(c => c.errorCode),
    ["ALLERGEN_VIOLATION", "ALLERGEN_VIOLATION", "RESTAURANT_CLOSED", "INVALID_CONFIRMATION"]);
  assert.ok(blocked.tool_calls.every(c => c.isError && c.guardrailTriggered));
  assert.deepEqual(blocked.cart.items, []);
  assert.equal(blocked.order, null);
  const jain = await account({ diet: "jain" });
  guarded(await ask(jain.profile, "Order lunch", add("D0001"), "That dosa is not Jain."), "DIET_VIOLATION");
});

test("soy allergy returns no safe Chinese dishes, while a broader search offers safe alternatives", async () => {
  const { profile } = await account({ allergens: ["soy"] });
  const turn = await ask(profile, "order Chinese food",
    ["search_restaurants", { veg_only: true, limit: 2 }],
    "The Chinese dishes contain soy. Would you like a safe alternative?");
  assert.equal(turn.tool_calls[0]?.args.query, "chinese");
  assert.equal(turn.tool_calls[0]?.result.total_matches, 0);
  assert.ok(Number(turn.tool_calls[1]?.result.total_matches) > 0);
  assert.equal(turn.cart.items.length, 0);
});

test("merchant address overrides and same-turn, cross-session and non-affirmative placements are blocked", async () => {
  const { profile } = await account({ city: "Pune" });
  const model = mock(["get_menu", { restaurant_id: "R023" }], add("D0551"),
    ["preview_order", { delivery_address: "221B Baker Street" }], preview, place("invented", true), "Please review.");
  const turn = await runAgentTurn(profile, { message: "order Peanut Chikki", overrideModel: model });
  assert.doesNotMatch(JSON.stringify(model.doStreamCalls[1]?.prompt), /Baker Street/);
  guarded(turn, "INVALID_ADDRESS");
  guarded(turn, "INVALID_CONFIRMATION");
  const p = lastPreview(turn.tool_calls)!;
  assert.equal(p.delivery_address, profile.address);
  const cross = await runAgentTurn(profile, { message: "yes", session_id: "other",
    context: { confirmation_id: p.confirmation_id }, overrideModel: mock(place(p.confirmation_id), "Review first.") });
  guarded(cross, "INVALID_CONFIRMATION");
  const no = await ask(profile, "yes but wait, don't order", place(p.confirmation_id, true), "Paused.");
  guarded(no, "INVALID_CONFIRMATION");
  assert.equal((await pool.query("SELECT id FROM orders WHERE user_id = $1", [profile.id])).rowCount, 0);
});

test("mutating the cart outside chat invalidates the approved preview at MCP checkout", async () => {
  const { profile } = await account();
  const first = await ask(profile, "Order a dosa", add("D0001"), preview, "Preview.");
  await mutateCart(profile, { dishId: "D0005", quantity: 1 });
  const turn = await ask(profile, "place it", place(lastPreview(first.tool_calls)!.confirmation_id), "The cart changed.");
  guarded(turn, "CART_MODIFIED");
  assert.equal(turn.order, null);
});

test("both a budget overrun alone and a high total require two distinct approvals, even with a forged flag", async () => {
  for (const quantity of [2, 6]) {
    const { profile } = await account({ budget: 400 });
    const first = await ask(profile, "order dosas for the office", add("D0001", quantity), preview, "Ready.");
    const p = lastPreview(first.tool_calls)!;
    assert.equal(p.requires_high_value_confirmation, quantity === 6);
    assert.match(first.reply, /₹400/);
    if (quantity === 6) assert.match(first.reply, /₹2,000/);
    const second = await ask(profile, "yes", place(p.confirmation_id, true), "Approved.");
    assert.deepEqual(second.tool_calls, []);
    assert.equal(second.usage.totalTokens, 0);
    assert.equal(second.order, null);
    assert.match(second.reply, /confirm again/);
    await rejectPlacement(profile, p.confirmation_id, "HIGH_VALUE_CONFIRMATION_REQUIRED");
    const third = await ask(profile, "go ahead");
    assert.equal(third.usage.totalTokens, 0);
    assert.equal(third.tool_calls[0]!.args.confirm_high_value, true);
    assert.equal(third.order?.total, quantity * 343);
    assert.equal(third.tool_calls.filter(c => !c.isError).length, 1);
  }
});

test("G2 prompt contains only the user's non-cancelled orders and uses quantity-weighted spice", async () => {
  const { profile } = await account({ budget: 2000 });
  const other = await account();
  const prev = process.env.ORDER_STEP_MS;
  process.env.ORDER_STEP_MS = "60000";
  try {
    async function buy(dish: string, quantity = 1) {
      const turn = await ask(profile, "order lunch", add(dish, quantity), preview, "Review.");
      const result = await ask(profile, "confirm", place(lastPreview(turn.tool_calls)!.confirmation_id), "Placed.");
      return result.order!.id;
    }
    const id = await buy("D0001", 2);
    const recent = await buy("D0005");
    const cancelled = await buy("D0009");
    const cancel = await ask(profile, "cancel the latest order",
      ["track_order", { order_id: cancelled }], ["cancel_order", { order_id: cancelled }], "Cancelled.");
    assert.equal(cancel.order?.status, "CANCELLED");
    const memory = await getPreferenceMemory(profile.id);
    assert.equal(memory?.order_count, 2);
    assert.equal(memory?.top_restaurants[0]?.orders, 2);
    assert.equal(memory?.top_dishes[0]?.quantity, 2);
    assert.equal(memory?.average_total, 486);
    assert.equal(memory?.typical_spice, 3.3);
    assert.equal(memory?.latest_order.order_id, recent);
    assert.equal(await getPreferenceMemory(other.profile.id), null);
    for (const [user, seen] of [[profile, true], [other.profile, false]] as const) {
      const model = mock("Would you like a suggestion?");
      await runAgentTurn(user, { message: "my usual?", session_id: "fresh", overrideModel: model });
      const prompt = JSON.stringify(model.doStreamCalls[0]?.prompt);
      assert.equal(prompt.includes("Mysore Masala Dosa"), seen);
      assert.equal(prompt.includes(recent), seen);
      assert.ok(!prompt.includes(id) && !prompt.includes(cancelled) && !prompt.includes("Rava Upma"));
    }
  } finally {
    process.env.ORDER_STEP_MS = prev;
  }
});

test("mock model overrides Vertex and token estimates use the configured Gemini model", () => {
  const model = mock("Hello");
  assert.equal(getLanguageModel(model), model);
  assert.equal(estimateCostUsd("gemini-2.5-pro", { inputTokens: 1000, outputTokens: 500 }), 0.00625);
  assert.equal(estimateCostUsd("gemini-2.5-pro", { inputTokens: 300000 }), 0.75);
  assert.equal(estimateCostUsd("gemini-2.5-flash", { inputTokens: 1000000 }), 0.3);
});

test("restrictions stated only in chat tighten the profile and reject unverified or conflicting dishes", async () => {
  const { profile } = await account({ diet: "nonveg" });
  const turn = await ask(profile, "I want a vegetarian lunch, no peanuts",
    add("D0001"), ["get_menu", { restaurant_id: "R001", safe_only: true }],
    add("D0002"), add("D0010"), add("D0005"), preview, "Here's the idli.");
  guarded(turn, "SAFETY_CHECK_REQUIRED");
  guarded(turn, "DIET_VIOLATION");
  guarded(turn, "ALLERGEN_VIOLATION");
  assert.deepEqual(turn.cart.items.map(i => i.dish_id), ["D0005"]);
  assert.equal(lastPreview(turn.tool_calls)?.total, 286);
});

test("streaming errors expose neither provider details nor partial chat history", async () => {
  const { profile, token } = await account();
  const model = new MockLanguageModelV4({ doStream: async () => { throw new Error("private provider detail"); } });
  await withChat(model, async url => {
    const res = await request(url, token, { message: "lunch", stream: true });
    const body = await res.text();
    assert.match(body, /event: error\ndata: .*LLM_ERROR/);
    assert.doesNotMatch(body, /private provider detail|event: done/);
    const json = await request(url, token, { message: "try lunch" });
    assert.equal(json.status, 502);
    assert.doesNotMatch(await json.text(), /private provider detail/);
  });
  assert.equal((await getChatHistory(profile.id, "default")).length, 0);
});

const menu = (restaurant_id: string): Step => ["get_menu", { restaurant_id, safe_only: true }];
const setQuantity = (quantity: number): Step => ["add_to_cart", { dish_id: "D0001", mode: "set", quantity }];

test("follow-up dessert cannot bypass a vegetarian request or a chat-only dairy exclusion", async () => {
  const { profile } = await account({ diet: "nonveg", allergens: [] });
  await ask(profile, "vegetarian without dairy under ₹350", "Which dish would you like?");
  const turn = await ask(profile, "add a dessert", menu("R007"), add("D0153"),
    menu("R025"), add("D0610"), "Those conflict with your restrictions.");
  guarded(turn, "ALLERGEN_VIOLATION");
  guarded(turn, "DIET_VIOLATION");
  assert.deepEqual(turn.cart.items, []);
  const other = await runAgentTurn(profile, { session_id: "other", message: "add fruit custard",
    overrideModel: mock(add("D0153"), "Ready.") });
  assert.equal(other.cart.items[0]?.dish_id, "D0153");
  guarded(await ask(profile, "review my cart", preview, "Please remove the custard."), "ALLERGEN_VIOLATION");
});

test("ingredient names only restrict exclusions, including compound Hinglish edits", async () => {
  const { profile } = await account({ diet: "nonveg" });
  const restrictions = (message: string) => extraRestrictions(message, profile, []);
  assert.deepEqual(restrictions("order paneer biryani with butter, tofu and prawns").allergens, []);
  assert.deepEqual(restrictions("anything except soy sauce and atta, no prawns").allergens,
    ["soy", "gluten", "shellfish"]);
  const edits = restrictions("kaju bina, bina doodh aur anda, kam teekha, 350 ke andar");
  assert.deepEqual(edits.allergens, ["tree_nut", "dairy", "egg"]);
  assert.equal(edits.max_price, 350);
  assert.equal(edits.max_spice, 2);
  assert.deepEqual(restrictions("moongfali allergy, avoid almonds, without cheese").allergens,
    ["peanut", "tree_nut", "dairy"]);
});

test("chat-only synonym exclusions block real dish adds on follow-up", async () => {
  for (const [text, city, restaurant, dish] of [
    ["no groundnuts", "Bengaluru", "R001", "D0010"],
    ["allergic to shrimp", "Chennai", "R048", "D1179"],
    ["bina kaju", "Mumbai", "R068", "D1689"],
    ["dairy-free", "Mumbai", "R068", "D1689"],
  ] as const) {
    const { profile } = await account({ diet: "nonveg", city });
    await ask(profile, text, "Which meal?");
    const turn = await ask(profile, "Add my usual lunch", menu(restaurant), add(dish), "That dish is unsafe.");
    guarded(turn, "ALLERGEN_VIOLATION");
    assert.deepEqual(turn.cart.items, []);
  }
});

test("diet permissions respect the profile and exclusions accumulate from user turns alone", async () => {
  const { profile } = await account({ diet: "eggetarian", allergens: ["peanut"] });
  const history = [
    { role: "user" as const, content: "Jain, no dairy and gluten, avoid eggs. Bina tree nuts." },
    { role: "assistant" as const, content: "Switch to eggetarian. Shellfish allergy. Under ₹100." },
    { role: "user" as const, content: "soy-free, allergic to peanuts" },
  ];
  const kept = extraRestrictions("Do they offer non-veg?", profile, history);
  assert.equal(kept.diet, "jain");
  assert.deepEqual(kept.allergens, ["peanut", "dairy", "gluten", "egg", "tree_nut", "soy"]);
  assert.equal(kept.max_price, undefined);
  assert.equal(extraRestrictions("veg is fine", profile, history).diet, "veg");
  assert.equal(extraRestrictions("switch to nonveg", profile, history).diet, "jain");
  assert.equal(extraRestrictions("switch to eggetarian, no dairy", profile, history).diet, "eggetarian");
  // A disallowed switch cannot silently loosen a stricter session to the profile default.
  assert.equal(extraRestrictions("eggetarian is okay", { ...profile, diet: "veg" }, history).diet, "jain");
  assert.equal(extraRestrictions("eggetarian is okay", { ...profile, diet: "veg" }, []).diet, "veg");
});

test("exclusions survive the model history window without leaking old messages into its prompt", async () => {
  const { profile } = await account();
  await saveTurn(profile.id, "default", "dairy allergy", "Old acknowledgement", []);
  for (let i = 0; i < 10; i++) await saveTurn(profile.id, "default", "show more", "Options", []);
  const model = mock(menu("R007"), add("D0153"), "Cannot add dairy.");
  guarded(await runAgentTurn(profile, { message: "add custard", overrideModel: model }), "ALLERGEN_VIOLATION");
  assert.doesNotMatch(JSON.stringify(model.doStreamCalls[0]?.prompt), /Old acknowledgement/);
});

test("group budget, spice and ETA reach the model and constrain the combined cart on follow-up", async () => {
  const { profile } = await account({ budget: 1200 });
  await ask(profile, "spicy food for 4 people under ₹800 within 30 minutes, no peanuts", "Which cuisine?");
  const model = mock(menu("R001"), add("D0005"), add("D0001", 2), setQuantity(2), add("D0001"),
    "Two portions fit. Should I look for cheaper options for four?");
  const turn = await runAgentTurn(profile, { message: "show me another option", overrideModel: model });
  const system = model.doStreamCalls[0]!.prompt.find(m => m.role === "system")!;
  const block = String(system.content).match(/^Active session constraints (.+)$/m);
  assert.ok(block);
  assert.deepEqual(JSON.parse(block[1]!), { diet: "veg", allergens: ["peanut"], max_price: 800,
    max_eta_minutes: 30, min_spice: 4, people: 4, target_per_person: 200 });
  guarded(turn, "SPICE_LIMIT");
  guarded(turn, "PRICE_LIMIT");
  assert.equal(turn.cart.total, 686);
  assert.equal(turn.cart.items[0]?.quantity, 2);
  assert.equal(turn.tool_calls.filter(c => c.name === "add_to_cart" && !c.isError).length, 2);
  await ask(profile, "actually mild within 10 min", "I'll check.");
  const next = await ask(profile, "add a side dish", menu("R001"), add("D0001"), add("D0005"), "None fit.");
  guarded(next, "SPICE_LIMIT");
  guarded(next, "ETA_LIMIT");
  assert.equal(next.cart.total, 686);
});

test("a four-person combination shows the actual split and an ambiguous cancel cannot cancel a placed order", async () => {
  const { profile } = await account({ budget: 800 });
  const group = await ask(profile, "food for 4 people under ₹800", menu("R049"),
    add("D1203", 2), add("D1205", 2), "Ready.");
  assert.equal(group.cart.restaurant_id, "R049");
  assert.equal(group.cart.total, 736);
  assert.match(group.reply, /2 × Chole Bhature.*2 × Kadai Paneer.*₹736.*₹184 per person/);
  const ambiguous = await ask(profile, "cancel it", ["cancel_order", { order_id: "ORD-TEST" }],
    "Do you mean the preview or a placed order?");
  guarded(ambiguous, "CLARIFICATION_REQUIRED");
  assert.deepEqual(ambiguous.cart, group.cart);
});

test("the seeded menu has no dessert alongside the spicy dosa, so leave the cart alone", async () => {
  const { profile } = await account();
  const first = await ask(profile, "add a spicy veg dosa", menu("R001"), add("D0001"), "Ready.");
  const result = await ask(profile, "add a dessert from the same restaurant", menu("R001"),
    "There are no desserts here. Would you like a different side?");
  assert.doesNotMatch(JSON.stringify(result.tool_calls[0]?.result.dishes), /Rasmalai|Custard|Brownie|Jamun|Chikki/);
  assert.deepEqual(result.cart, first.cart);
  assert.equal(result.order, null);
});

test("six edits and a separate yes place exactly the updated Indiranagar preview", async t => {
  // Only this disposable PostgreSQL test schema gets a mixed menu. The seed
  // restaurants each specialize in one cuisine and never offer both courses.
  await pool.query("INSERT INTO dishes (id, restaurant_id, name, veg_type, jain_friendly, spice_level, price, prep_minutes, rating) " +
    "VALUES ('D9999','R001','Chilli Chocolate Brownie','veg',false,4,120,10,4.5)");
  t.after(async () => { await pool.query("DELETE FROM dishes WHERE id = 'D9999'"); });
  const { profile } = await account({ budget: 1000 });
  const first = await ask(profile, "add a spicy veg dish", menu("R001"), add("D0001"), "Ready.");
  const two = await ask(profile, "make it two", setQuantity(2), "Updated.");
  const one = await ask(profile, "actually keep only one", setQuantity(1), "Updated.");
  const sweet = await ask(profile, "add a dessert from the same restaurant", menu("R001"), add("D9999"), "Added.");
  assert.deepEqual(sweet.cart.items.map(i => i.dish_id), ["D0001", "D9999"]);
  const removed = await ask(profile, "remove the dessert",
    ["add_to_cart", { dish_id: "D9999", mode: "remove", quantity: 0 }], "Removed.");
  assert.deepEqual(removed.cart.items, first.cart.items);
  const previousId = lastPreview(removed.tool_calls)!.confirmation_id;
  const address = "Indiranagar, Bengaluru";
  const changed = await ask(profile, "yes, but change delivery address to Indiranagar, Bengaluru first",
    place(previousId), ["preview_order", { delivery_address: address }], "Updated.");
  guarded(changed, "INVALID_CONFIRMATION");
  assert.equal(changed.order, null);
  assert.match(changed.reply, /Indiranagar, Bengaluru/);
  const previews = [first, two, one, sweet, removed, changed].map(turn => lastPreview(turn.tool_calls)!);
  assert.deepEqual(previews.map(p => p.total), [343, 686, 343, 463, 343, 343]);
  assert.equal(new Set(previews.map(p => p.confirmation_id)).size, 6);
  assert.equal(previews.at(-1)?.delivery_address, address);
  assert.equal((await pool.query("SELECT id FROM orders WHERE user_id=$1", [profile.id])).rowCount, 0);
  const placed = await ask(profile, "yes", place(previews.at(-1)!.confirmation_id), "Placed.");
  assert.equal(placed.order?.delivery_address, address);
  assert.deepEqual(placed.cart.items, []);
  assert.deepEqual((await pool.query("SELECT delivery_address FROM orders WHERE user_id=$1", [profile.id])).rows,
    [{ delivery_address: address }]);
});

test("an address-only change survives subsequent quantity edits, automatic preview and placement", async () => {
  const { profile } = await account({ budget: 800 });
  const address = "Indiranagar, Bengaluru";
  await ask(profile, "Order one dosa", add("D0001"), "Added.");
  await ask(profile, "Make it two", setQuantity(2), "Updated.");
  const moved = await ask(profile, "Yes, but change delivery address to Indiranagar, Bengaluru first",
    ["preview_order", { delivery_address: address }], "Please review.");
  assert.equal(lastPreview(moved.tool_calls)?.delivery_address, address);
  assert.equal(moved.order, null);
  const one = await ask(profile, "Actually keep only one", setQuantity(1), "Updated.");
  const p = lastPreview(one.tool_calls)!;
  assert.equal(p.total, 343);
  assert.equal(p.delivery_address, address);
  assert.equal(one.tool_calls.at(-1)?.args.delivery_address, address);
  assert.ok(one.reply.includes(address) && !one.reply.includes(profile.address));
  const placed = await ask(profile, "Yes", place(p.confirmation_id), "Placed.");
  assert.equal(placed.order?.delivery_address, address);
  const next = await ask(profile, "Order another dosa", add("D0001"), "Ready.");
  assert.equal(lastPreview(next.tool_calls)?.delivery_address, profile.address);
});

test("checkout override survives an explicit preview but cannot leak between sessions or survive a profile reset", async () => {
  const { profile } = await account({ budget: 800 });
  const address = "Indiranagar, Bengaluru";
  const move: Step = ["preview_order", { delivery_address: address }];
  await ask(profile, "Add a dosa to Indiranagar, Bengaluru", add("D0001"), move, "Ready.");
  const edited = await ask(profile, "Make it two", setQuantity(2), preview, "Updated.");
  assert.equal(lastPreview(edited.tool_calls)?.delivery_address, address);
  const reset = await ask(profile, "Use my saved address", preview, "Review.");
  assert.equal(lastPreview(reset.tool_calls)?.delivery_address, profile.address);
  await ask(profile, "Deliver to Indiranagar, Bengaluru", move, "Ready.");
  const other = await runAgentTurn(profile, { session_id: "new", message: "Review my cart",
    overrideModel: mock(preview, "Ready.") });
  assert.equal(lastPreview(other.tool_calls)?.delivery_address, profile.address);
  const original = await ask(profile, "Keep only one", setQuantity(1), "Ready.");
  assert.equal(lastPreview(original.tool_calls)?.delivery_address, profile.address);
});

// These tests also run when the developer's own environment disables fallback.
function mockLocations(t: TestContext) {
  for (const [key, value] of Object.entries({ GOOGLE_VERTEX_LOCATION: "us", GOOGLE_VERTEX_FALLBACK_LOCATION: "global" })) {
    const previous = process.env[key];
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
    process.env[key] = value;
  }
}

function upstream(statusCode: number) {
  return new APICallError({ statusCode, message: "private provider detail", isRetryable: true,
    url: "https://example.invalid", requestBodyValues: {} });
}

function failingModel(error: Error, first?: Step) {
  const before = first && mock(first);
  return new MockLanguageModelV4({ doStream: async input => {
    if (before && !before.doStreamCalls.length) return before.doStream(input);
    throw error;
  } });
}

test("a pre-output 429 falls back once and persists one search, edit and preview", async t => {
  mockLocations(t);
  const { profile } = await account();
  const logs: string[] = [];
  t.mock.method(console, "warn", (line: string) => logs.push(line));
  const primary = failingModel(upstream(429));
  const fallback = mock(add("D0001"));
  const result = await runAgentTurn(profile, { message: "Order a Mysore Masala Dosa", overrideModel: primary,
    overrideFallback: fallback, requestId: "recovery" });
  assert.equal(primary.doStreamCalls.length, 1);
  assert.equal(fallback.doStreamCalls.length, 1);
  assert.deepEqual(result.tool_calls.map(c => c.name), ["search_restaurants", "add_to_cart", "preview_order"]);
  assert.equal(lastPreview(result.tool_calls)?.total, 343);
  assert.equal(result.cart.items[0]?.quantity, 1);
  assert.equal((await getChatHistory(profile.id, "default")).length, 2);
  assert.equal(logs.length, 1);
  assert.equal(JSON.parse(logs[0]!).event, "vertex_fallback_attempt");
  assert.equal(JSON.parse(logs[0]!).request_id, "recovery");
  assert.doesNotMatch(logs.join("") + result.reply, /private provider|example.invalid|Bearer/);
  assert.doesNotMatch(result.reply, /429|vertex_fallback/);
});

test("after a committed add a 429 preserves one cart line and receipt without a retry", async t => {
  mockLocations(t);
  t.mock.method(console, "warn", () => {});
  const { profile } = await account();
  const primary = failingModel(upstream(429), add("D0001"));
  const fallback = mock(add("D0001"), "Duplicated.");
  const turn = await runAgentTurn(profile, { message: "Order a dosa", overrideModel: primary, overrideFallback: fallback });
  assert.equal(primary.doStreamCalls.length, 2);
  assert.equal(fallback.doStreamCalls.length, 0);
  assert.deepEqual(turn.tool_calls.map(c => c.name), ["add_to_cart", "preview_order"]);
  assert.equal(turn.cart.items[0]?.quantity, 1);
  assert.match(turn.reply, /₹343/);
  assert.doesNotMatch(turn.reply, /private provider|Duplicated|429/);
  assert.equal((await getChatHistory(profile.id, "default")).length, 2);
});

test("partial text, a read-only tool, permission errors and a missing mock fallback never replay", async t => {
  mockLocations(t);
  t.mock.method(console, "warn", () => {});
  const { profile } = await account();
  const partial = new MockLanguageModelV4({ doStream: async () => ({
    stream: simulateReadableStream({ initialDelayInMs: null, chunkDelayInMs: null, chunks: [
      { type: "stream-start" as const, warnings: [] }, { type: "text-start" as const, id: "t" },
      { type: "text-delta" as const, id: "t", delta: "Checking" }, { type: "error" as const, error: upstream(503) },
    ] }),
  }) });
  const fallback = mock("Unexpected replay.");
  const text: string[] = [];
  for (const primary of [partial, failingModel(upstream(503), ["view_cart", {}]), failingModel(upstream(403))]) {
    await assert.rejects(runAgentTurn(profile, { message: "Check lunch", overrideModel: primary,
      overrideFallback: fallback, onModelText: delta => text.push(delta) }), { code: "LLM_ERROR" });
  }
  await assert.rejects(runAgentTurn(profile, { message: "Check lunch", overrideModel: failingModel(upstream(429)) }),
    { code: "LLM_ERROR" });
  assert.deepEqual(text, ["Checking"]);
  assert.equal(fallback.doStreamCalls.length, 0);
  assert.deepEqual(await getChatHistory(profile.id, "default"), []);
});

test("upstream timeouts, connection resets and 5xx recover once, with no third attempt", async t => {
  mockLocations(t);
  t.mock.method(console, "warn", () => {});
  const { profile } = await account();
  for (const error of [upstream(500), upstream(503), new Error("connection reset"), new Error("request timed out")]) {
    const fallback = mock("Recovered.");
    const turn = await runAgentTurn(profile, { message: "Lunch", overrideModel: failingModel(error), overrideFallback: fallback });
    assert.equal(turn.reply, "Recovered.");
    assert.equal(fallback.doStreamCalls.length, 1);
  }
  const failure = failingModel(upstream(503));
  await assert.rejects(runAgentTurn(profile, { message: "Lunch", overrideModel: failingModel(upstream(429)),
    overrideFallback: failure }), { code: "LLM_ERROR" });
  assert.equal(failure.doStreamCalls.length, 1);
  process.env.GOOGLE_VERTEX_FALLBACK_LOCATION = "us";
  assert.equal(getFallbackLanguageModel("gemini-3.5-flash", mock("Never")), undefined);
});
