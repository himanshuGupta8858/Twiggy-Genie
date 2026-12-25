import type { Allergen, City, Diet, Dish, OrderStatus, Restaurant } from "@twiggy/shared";

export type Profile = {
  id: string; name: string; city: City; address: string; diet: Diet;
  allergens: Allergen[]; budget: number; is_eval_user: boolean;
};
export type Session = { token: string; user: Profile };
export type MealContext = {
  city: City; time_slot: string; ist_hour: number;
  weather: { condition: string; temperature_c: number | null; source: "open-meteo" | "met.no" | "fallback" };
  suggestions: { label: string; prompt: string; tag: string }[];
};
export type Language = "en-IN" | "hi-IN";
export type Place = Pick<Restaurant, "id" | "name" | "cuisine" | "rating" | "is_open"> & {
  estimated_eta_min: number | null; matching_safe_dish_count: number;
};
export type Food = Dish & { eta_minutes: number; is_safe_for_user: boolean; safety_violations: { message: string }[] };
export type Line = Pick<Dish, "name" | "veg_type" | "jain_friendly" | "allergens" | "spice_level"> & {
  dish_id: string; quantity: number; unit_price: number; line_total: number;
};
type Bill = { items: Line[]; total: number; estimated_eta_minutes: number; user_budget: number };
export type Cart = Bill & {
  restaurant: { name: string; id: string } | null; exceeds_budget: boolean; exceeds_2000_limit: boolean;
};
export type Preview = Bill & {
  restaurant_name: string; delivery_address: string; expires_at: string; confirmation_id: string;
  requires_high_value_confirmation: boolean; budget_exceeded: boolean; warnings: string[];
};
export type Order = {
  order_id: string; status: OrderStatus; delivery_address: string; total: number; items: Line[];
  created_at: string; updated_at: string; eta_remaining_minutes: number; eta_minutes: number;
  confirmation_id: string; status_history: { status: OrderStatus; at: string }[];
};
export type Milestone = { order_id: string; status: OrderStatus; at: string };
type Call = { id: string; name: string; args: Record<string, unknown> };
type Result = {
  id: string; name: string; result: Record<string, unknown>; durationMs: number;
  isError: boolean; guardrailTriggered: boolean; errorCode?: string;
};
export type Trace = Call & Partial<Result>;
export type Message = {
  id: string; role: "user" | "assistant"; content: string; tool_calls: Trace[] | null; failed?: boolean;
};
export type ChatEvent = {
  tool_call: Call; tool_result: Result; text_delta: { delta: string };
  cart_updated: { cart: Cart }; order_placed: { order: Order };
  done: { reply: string; tool_calls: Trace[]; cart: Cart; order: Order | null };
  error: { code: string; message: string };
};
export class ApiError extends Error {
  constructor(message: string, public code: string) { super(message); }
}
export const reason = (e: unknown) => e instanceof Error ? e.message : "Could not complete the request.";
export const money = (n: number) => "₹" + n.toLocaleString("en-IN");
export const tokenKey = "twiggy.token";

async function request(path: string, token: string, method: string, body?: unknown, signal?: AbortSignal) {
  const res = await fetch("/api" + path, {
    method, signal, headers: {
      ...(token && { Authorization: "Bearer " + token }),
      ...(body !== undefined && { "Content-Type": "application/json" }),
      ...(path === "/chat" && { Accept: "text/event-stream" }),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    if (res.status === 401 && token && token === localStorage.getItem(tokenKey)) {
      window.dispatchEvent(new Event("twiggy:expired"));
    }
    const problem = (await res.json().catch(() => null))?.error;
    throw new ApiError(problem?.message ?? `Request failed (${res.status}).`, problem?.code);
  }
  return res;
}
export async function api<T>(path: string, token = "", method = "GET", body?: unknown, signal?: AbortSignal): Promise<T> {
  return (await request(path, token, method, body, signal)).json();
}

// The fetch stream can split anywhere, including in a UTF-8 character or the frame delimiter.
export async function streamChat(token: string, message: string, session_id: string, signal: AbortSignal,
  context: { time_of_day: string | null; weather: MealContext["weather"] | null; language_hint: Language },
  handlers: { [K in keyof ChatEvent]: (data: ChatEvent[K]) => void }) {
  const response = await request("/chat", token, "POST", { message, session_id, stream: true, context }, signal);
  if (!response.body) throw new Error("Chat stream unavailable.");
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  try {
    for (;;) {
      const part = await reader.read();
      buffer += part.value ?? "";
      const frames = buffer.split(/\r?\n\r?\n/);
      buffer = frames.pop()!;
      for (const frame of frames) {
        const lines = frame.split(/\r?\n/);
        const name = lines.find(l => l.startsWith("event:"))?.slice(6).trim();
        if (!name || !Object.hasOwn(handlers, name)) continue;
        const data = lines.filter(l => l.startsWith("data:")).map(l => l.slice(5).trimStart()).join("\n");
        handlers[name as keyof ChatEvent](JSON.parse(data));
        if (name === "done" || name === "error") return;
      }
      if (part.done) throw new Error("The connection ended before Genie finished. Check your cart before retrying.");
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}
