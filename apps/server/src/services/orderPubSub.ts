import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { pool } from "../db/connection.js";
import type { Order } from "./orders.js";

const source = randomUUID();
let listener: Client | undefined;

// One dedicated session for LISTEN. Send only an opaque order ID and history
// positions. Resolve ownership and status from this instance's own schema.
export function notifyOrders(changes: Order[]) {
  if (process.env.ORDER_PUBSUB_PG !== "true" || !changes.length) return;
  const payload = JSON.stringify({ source, id: changes[0]!.id,
    first: changes[0]!.status_history.length, last: changes.at(-1)!.status_history.length });
  void pool.query("SELECT pg_notify('twiggy_order_events', $1)", [payload])
    .catch(() => console.warn("Order notification failed. Local updates remain active."));
}

export async function startOrderPubSub(emit: (order: Order) => void) {
  if (process.env.ORDER_PUBSUB_PG !== "true" || listener) return;
  const client = new Client({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 5000 });
  listener = client;
  const fallback = () => {
    if (listener !== client) return;
    console.warn("Order listener unavailable. Continuing with local updates.");
    void closeOrderPubSub();
  };
  client.on("error", fallback);
  client.on("notification", async ({ payload }) => {
    if (!payload || listener !== client) return;
    try {
      const event = JSON.parse(payload);
      if (event.source === source || typeof event.id !== "string" ||
          !Number.isInteger(event.first) || !Number.isInteger(event.last) || event.first < 1) return;
      const { rows: [order] } = await pool.query<Order>("SELECT * FROM orders WHERE id = $1", [event.id]);
      if (!order || listener !== client || order.status_history.length !== event.last) return;
      for (let i = event.first; i <= event.last; i++) {
        const entry = order.status_history[i - 1]!;
        emit({ ...order, status: entry.status, updated_at: new Date(entry.at), status_history: order.status_history.slice(0, i) });
      }
    } catch {
      console.warn("Unable to read order notification.");
    }
  });
  try {
    await client.connect();
    await client.query("LISTEN twiggy_order_events");
  } catch {
    fallback();
  }
}

export async function closeOrderPubSub() {
  const client = listener;
  listener = undefined;
  await client?.end().catch(() => console.warn("Order listener disconnected."));
}
