import { randomUUID } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import { normalizeAllergen, type Dish } from "@twiggy/shared";
import { tool } from "ai";
import { z } from "zod";
import { AppError } from "../errors.js";
import * as schema from "../mcp/schemas.js";
import { createUserMcpServer } from "../mcp/server.js";
import type { User } from "../services/auth.js";
import { getDishSafetyViolations } from "../services/guardrails.js";
import type { Approval } from "./approval.js";

type Data = Record<string, unknown>;
export type ToolTraceEntry = {
  id: string; name: string; args: Data; result: Data; isError: boolean;
  errorCode?: string; guardrailTriggered: boolean; durationMs: number;
};
export type Emit = (
  name: "tool_call" | "tool_result" | "cart_updated" | "order_placed" | "text_delta", data: Data,
) => void;
type Turn = { message: string; approval: Approval; emit: Emit; signal?: AbortSignal; hasPriorDish: boolean };

function failure(code: string, message: string) {
  return { error: { code, message } };
}

// Profile checks always run again inside MCP. A chat request can further restrict this turn.
function extraRestrictions(message: string, user: User) {
  const excludes = /\b(?:no|without|avoid(?:ing)?|allergic to|bina)\s+(peanuts?|tree[ _-]?nuts?|eggs?|soy|gluten|dairy|shellfish)\b|\b(peanuts?|tree[ _-]?nuts?|eggs?|soy|gluten|dairy|shellfish)[ -](?:free|allergy)\b/gi;
  const allergens = Array.from(message.matchAll(excludes), m => normalizeAllergen((m[1] ?? m[2])!))
    .filter(a => !user.allergens.some(known => known === a));
  const diet = /\b(?:jain|bina pyaz lehsun)\b/i.test(message) ? "jain"
    : /\b(?:veg|vegetarian)\b/i.test(message) && !/\bnon[- ]?veg(?:etarian)?\b/i.test(message)
      && user.diet !== "jain" ? "veg" : user.diet;
  return allergens.length || diet !== user.diet ? { allergens, diet } : undefined;
}

async function call(client: Client, name: string, args: Data): Promise<Data> {
  const response = CallToolResultSchema.parse(await client.callTool({ name, arguments: args }));
  if (response.isError) {
    const block = response.content[0];
    if (block?.type === "text") {
      try { return JSON.parse(block.text); } catch { /* MCP validation failure */ }
    }
    return failure("VALIDATION_ERROR", "Invalid tool request.");
  }
  if (!response.structuredContent) return failure("MCP_ERROR", "Missing tool result.");
  // Merchant copy has no role in commerce decisions. Omit it from model, SSE and stored traces.
  return JSON.parse(JSON.stringify(response.structuredContent,
    (key, value) => key === "untrusted_description" ? undefined : value));
}

// Keep the original MCP payload in the user trace. Later model steps only need
// decision fields, not coordinates, travel breakdowns or repeated restaurant metadata.
function catalogForModel(name: string, result: Data): Data {
  if (name === "search_restaurants") {
    const { city, total_matches, restaurants } = result as z.infer<typeof schema.searchOutput>;
    return { city, total_matches, restaurants: restaurants.map(r => ({
      id: r.id, name: r.name, cuisine: r.cuisine, rating: r.rating, is_open: r.is_open,
      matching_safe_dish_count: r.matching_safe_dish_count,
      sample_safe_dishes: r.sample_safe_dishes.map(d => ({
        id: d.id, name: d.name, price: d.price, veg_type: d.veg_type, jain_friendly: d.jain_friendly,
        allergens: d.allergens, spice_level: d.spice_level, eta_minutes: d.eta_minutes, rating: d.rating,
      })),
    })) };
  }
  if (name === "get_menu") {
    const { restaurant, dishes } = result as z.infer<typeof schema.menuOutput>;
    return { restaurant: { id: restaurant.id, name: restaurant.name, city: restaurant.city, is_open: restaurant.is_open },
      dishes: dishes.map(({ restaurant_id, prep_minutes, estimated_eta_minutes, ...dish }) => dish) };
  }
  return result;
}

function makeBridge(client: Client, descriptions: Map<string, string | undefined>,
  user: User, initial: z.infer<typeof schema.cartOutput>, turn: Turn) {
  const { approval, message, emit } = turn;
  const calls: ToolTraceEntry[] = [];
  const constraints = extraRestrictions(message, user);
  const seen = new Map<string, Pick<Dish, "allergens" | "jain_friendly" | "veg_type">>(
    initial.items.map(item => [item.dish_id, item]));
  let cart = initial;
  let order: z.infer<typeof schema.orderOutput> | null = null;
  const vague = /^(?:(?:(?:order|get me|i want) )?something nice|(?:bhai )?kuch ac+h+a sa)[.!?]*$/i.test(message);
  const orphan = /^(?:make it (?:two|2)|(?:do|2) kar do)[.!?]*$/i.test(message) && !cart.items.length && !turn.hasPriorDish;
  const clarification = approval.unresolvedChoice
    ? (approval.hindi ? "Kaunsi dish aur kitni plates chahiye?" : "Which dish and quantity would you like?")
    : vague
    ? (approval.hindi ? "Kya pasand hai, teekha ya halka?" : "Would you prefer something spicy or mild?")
    : orphan ? (approval.hindi ? "Kis dish ki quantity do karun?" : "Which dish would you like two of?") : undefined;
  const stop = /\b(?:mat karo|mat karna|ruko|nahi+ karna)\b|^(?:nahi+|mat)[.!?]*$/i.test(message);
  const requestedName = /\bfrom\s+([\p{L} '&-]+\s+\d+)\b/iu.exec(message)?.[1];

  async function emptySearchReply() {
    const avoided = [...new Set([...user.allergens, ...constraints?.allergens ?? []])]
      .map(a => a.replaceAll("_", " ")).join(", ");
    const first = calls[0]?.args;
    const target = requestedName ?? message.match(/\b(?:chicken|paneer|veg|mutton)\s+biryanis?\b/i)?.[0]
      ?? first?.query ?? first?.cuisine;
    const label = typeof target === "string" && /^[\p{L}\d '&-]{1,60}$/u.test(target) ? " “" + target + "”" : "";
    const reason = approval.hindi
      ? user.city + " mein" + (label || " is request") + " ke liye koi match nahi mila." +
        (avoided ? " Main " + avoided + " se bachne ka dhyan rakhunga." : "")
      : "I found no matches" + (label ? " for" + label : "") + " in " + user.city + " with those filters." +
        (avoided ? " I’ll keep avoiding " + avoided + "." : "");
    const ask = approval.hindi ? " Ab kis dish ke liye dekhun?" : " Which other dish would you like me to check?";
    if (requestedName || cart.items.length || calls.some(c => c.result.city !== user.city)) return reason + ask;

    // Relax only the dish name and cuisine. A suggestion is never an edit or a checkout preview.
    const searches = calls.map(c => schema.searchInput.parse(c.args));
    const cap = message.match(/(?:under|within|below|up to)\s*₹?\s*(\d+)|(\d+)\s*ke andar/i);
    const eta = message.match(/(\d+)\s*min(?:ute)?s?\b/i);
    const max_price = Math.min(user.budget, Number(cap?.[1] ?? cap?.[2] ?? Infinity),
      ...searches.map(s => s.max_price ?? Infinity));
    const max_eta_minutes = Math.min(Number(eta?.[1] ?? Infinity), ...searches.map(s => s.max_eta_minutes ?? Infinity));
    const diet = constraints?.diet ?? user.diet;
    // Keep a requested main ingredient when a particular preparation isn't available.
    const ingredient = message.match(/\b(chicken|paneer|mutton|mushroom|tofu|fish|prawn)\s+biryanis?\b/i)?.[1];
    const filters = {
      city: user.city, diet, max_price, limit: 5,
      ...(ingredient && { query: ingredient }),
      veg_only: searches.some(s => s.veg_only || s.diet === "veg"),
      jain_only: searches.some(s => s.jain_only || s.diet === "jain"),
      min_spice: Math.max(...searches.map(s => s.min_spice ?? 0)),
      max_spice: Math.min(...searches.map(s => s.max_spice ?? 5)),
      min_rating: Math.max(...searches.map(s => s.min_rating ?? 0)),
      ...(Number.isFinite(max_eta_minutes) && { max_eta_minutes }),
    };
    const result = await execute(randomUUID(), "search_restaurants", filters);
    if (result.error) return reason + ask;
    const { restaurants } = calls.at(-1)!.result as z.infer<typeof schema.searchOutput>;
    const option = restaurants.flatMap(r => r.sample_safe_dishes
      .filter(d => r.is_open && r.city === user.city && d.is_safe_for_user &&
        !getDishSafetyViolations(d, { diet, allergens: constraints?.allergens ?? [] }).length &&
        searches.every(s => !s.diet || !getDishSafetyViolations(d, { diet: s.diet, allergens: [] }).length))
      .map(d => d.name + " (" + r.name + ", ₹" + d.price + ", " + d.eta_minutes + " min)"))[0];
    if (!option) {
      if (!approval.hindi && cap) return reason + " I couldn’t find a suitable alternative within ₹" +
        max_price + " either. Which other dish or budget would you like to try?";
      return reason + ask;
    }
    if (approval.hindi) {
      return reason + " Ek aur option hai " + option + " per plate. Kaunsi dish aur kitni plates chahiye?";
    }
    const prefix = /\b(?:desserts?|sweet|mithai|meetha)\b/i.test(message)
      ? " If you’re open to a different snack, I found " : " One alternative is ";
    return reason + prefix + option + " per serving. Which dish and quantity would you like?";
  }

  function guard(name: string, args: Data) {
    if (name === "place_order") {
      if (!approval.pending || approval.pending.confirmation_id !== args.confirmation_id ||
          calls.some(c => !c.isError && ["add_to_cart", "preview_order", "place_order"].includes(c.name))) {
        return failure("INVALID_CONFIRMATION", "Only a preview from the previous turn can be confirmed.");
      }
      if (approval.needsSecond && (!approval.canPlace || args.confirm_high_value !== true)) {
        return failure("HIGH_VALUE_CONFIRMATION_REQUIRED", "This total needs a second explicit approval.");
      }
      if (!approval.canPlace) return failure("INVALID_CONFIRMATION", "Wait for explicit confirmation.");
    }
    if (name === "add_to_cart" || name === "preview_order") {
      if (stop || clarification || (approval.accepted && approval.pending) ||
          calls.some(c => !c.isError && c.name === "place_order")) {
        return failure("CLARIFICATION_REQUIRED", "Do not edit the cart or replace the preview on this turn.");
      }
      if (requestedName && !calls.some(c => {
        const restaurants = c.result.restaurants;
        return c.name === "search_restaurants" && c.result.city === user.city &&
          Array.isArray(restaurants) && restaurants.some(r => r.name.toLowerCase() === requestedName.toLowerCase());
      })) return failure("CLARIFICATION_REQUIRED", "Find the exact local restaurant or ask which one to use.");
    }
    if (constraints && name === "add_to_cart" && args.mode !== "remove" && args.quantity !== 0) {
      const dish = seen.get(String(args.dish_id));
      if (!dish) return failure("SAFETY_CHECK_REQUIRED", "Verify this dish with search_restaurants or get_menu first.");
      const violation = getDishSafetyViolations(dish, constraints)[0];
      if (violation) return failure(violation.code, violation.message);
    }
    if (name === "preview_order" && typeof args.delivery_address === "string" && args.delivery_address !== user.address) {
      const index = message.toLowerCase().indexOf(args.delivery_address.toLowerCase());
      if (index < 0 || /\b(?:never|don't|do not|not)\b/i.test(message.slice(0, index))) {
        return failure("INVALID_ADDRESS", "Use the saved address or one explicitly provided by the user.");
      }
    }
    if (name === "cancel_order" && (stop || !/\bcancel\b/i.test(message) ||
        /\b(?:don't|do not|never|mat|nahi+)\s+cancel\b|\bcancel\s+(?:mat|nahi+)\b/i.test(message))) {
      return failure("CANCELLATION_NOT_REQUESTED", "Wait for the user to request cancellation.");
    }
  }

  function start(id: string, name: string, args: Data) {
    const started = performance.now();
    emit("tool_call", { id, name, args });
    return (result: Data) => {
      const errorCode = (result.error as { code: string } | undefined)?.code;
      const outcome = {
        id, name, result, isError: !!errorCode, ...(errorCode && { errorCode }),
        guardrailTriggered: !!errorCode && !["INTERNAL_ERROR", "MCP_ERROR"].includes(errorCode),
        durationMs: Math.round(performance.now() - started),
      };
      calls.push({ ...outcome, args });
      emit("tool_result", outcome);
      return result;
    };
  }

  // AI SDK rejects malformed calls before execute. Record those failures in the same trace.
  function invalid(id: string, name: string, input: unknown) {
    const args = z.record(z.string(), z.unknown()).safeParse(input).data ?? {};
    start(id, name, args)(failure(name === "place_order" ? "INVALID_CONFIRMATION" : "VALIDATION_ERROR",
      "Invalid or missing tool arguments."));
  }

  async function execute(id: string, name: string, args: Data) {
    turn.signal?.throwIfAborted();
    const finish = start(id, name, args);
    let result = guard(name, args) as Data | undefined;
    if (!result) {
      try { result = await call(client, name, args); }
      catch { result = failure("MCP_ERROR", "Tool request failed."); }
    }
    finish(result);
    if (result.error) return result;
    if (constraints && name === "search_restaurants") {
      const { restaurants } = result as Pick<z.infer<typeof schema.searchOutput>, "restaurants">;
      for (const r of restaurants) for (const dish of r.sample_safe_dishes) seen.set(dish.id, dish);
    }
    if (constraints && name === "get_menu") {
      for (const dish of result.dishes as Dish[]) seen.set(dish.id, dish);
    }
    if (name === "add_to_cart" || name === "view_cart") cart = schema.cartOutput.parse(result);
    if (name === "place_order" || name === "track_order" || name === "cancel_order") {
      order = schema.orderOutput.parse(result);
    }
    if (name === "place_order") {
      emit("order_placed", { order });
      cart = schema.cartOutput.parse(await call(client, "view_cart", {}));
    }
    if (name === "add_to_cart" || name === "place_order") emit("cart_updated", { cart });
    return catalogForModel(name, result);
  }

  function define<S extends z.ZodObject>(name: string, inputSchema: S) {
    return tool({
      description: descriptions.get(name),
      inputSchema,
      execute: (args, { toolCallId }) => execute(toolCallId, name, args as Data),
    });
  }
  const tools = {
    search_restaurants: define("search_restaurants", schema.searchInput),
    get_menu: define("get_menu", schema.menuInput),
    add_to_cart: define("add_to_cart", schema.cartInput),
    view_cart: define("view_cart", schema.emptyInput),
    preview_order: define("preview_order", schema.previewInput),
    place_order: define("place_order", schema.placeInput),
    track_order: define("track_order", schema.trackInput),
    cancel_order: define("cancel_order", schema.cancelInput),
  };
  return {
    tools, calls, invalid, clarification, emptySearchReply, get cart() { return cart; }, get order() { return order; },
    async ensurePreview() {
      const last = calls.findLast(c => c.name === "preview_order" ||
        (!c.isError && ["place_order", "add_to_cart"].includes(c.name)));
      if (last?.name === "add_to_cart" && cart.items.length) await execute(randomUUID(), "preview_order", {});
    },
  };
}

export async function withMcpTools<T>(
  user: User, turn: Turn, work: (bridge: ReturnType<typeof makeBridge>) => Promise<T>,
) {
  const client = new Client({ name: "twiggy-genie-agent", version: "0.1.0" });
  const server = createUserMcpServer(user);
  const [local, remote] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(remote);
    await client.connect(local);
    const { tools } = await client.listTools();
    const descriptions = new Map(tools.map(t => [t.name, t.description]));
    const cart = schema.cartOutput.safeParse(await call(client, "view_cart", {}));
    if (!cart.success) throw new AppError(502, "MCP_ERROR", "Could not read your cart.");
    return await work(makeBridge(client, descriptions, user, cart.data, turn));
  } finally {
    await Promise.allSettled([client.close(), server.close()]);
  }
}
