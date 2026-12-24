import { EventEmitter } from "node:events";
import type { OrderStatus } from "@twiggy/shared";
import { pool } from "../db/connection.js";
import type { Order } from "./orders.js";

const next: Partial<Record<OrderStatus, OrderStatus>> = {
  PLACED: "ACCEPTED", ACCEPTED: "PREPARING", PREPARING: "OUT_FOR_DELIVERY", OUT_FOR_DELIVERY: "DELIVERED",
};
export const activeStatuses = Object.keys(next);
const timers = new Map<string, NodeJS.Timeout>();
const events = new EventEmitter();

export function subscribe(userId: string, listener: (order: Order) => void) {
  events.on(userId, listener);
  return () => events.off(userId, listener);
}

// A single conditional update makes cancellation and a concurrent simulator tick mutually exclusive.
export async function transition(
  userId: string, orderId: string, from: OrderStatus[], to: OrderStatus, reason?: string,
) {
  const result = await pool.query<Order>(
    `UPDATE orders SET status = $3, updated_at = NOW(), cancel_reason = $5,
       status_history = status_history || jsonb_build_array(jsonb_build_object('status', $3::text, 'at', NOW()))
     WHERE user_id = $1 AND id = $2 AND status = ANY($4::text[]) RETURNING *`,
    [userId, orderId, to, from, reason ?? null],
  );
  return result.rows[0];
}

export function publishOrder(order: Order) {
  clearTimeout(timers.get(order.id));
  timers.delete(order.id);
  events.emit(order.user_id, order);
  scheduleOrder(order);
}

function scheduleOrder(order: Pick<Order, "id" | "status" | "user_id">) {
  const target = next[order.status];
  if (!target || timers.has(order.id)) return;
  const delay = Number(process.env.ORDER_STEP_MS ?? 8000);
  const timer = setTimeout(async () => {
    try {
      const updated = await transition(order.user_id, order.id, [order.status], target);
      if (timers.get(order.id) !== timer) return;
      timers.delete(order.id);
      if (updated) publishOrder(updated);
    } catch (error) {
      if (timers.get(order.id) !== timer) return;
      timers.delete(order.id);
      console.error("Order transition failed. Retrying.", order.id, error);
      scheduleOrder(order);
    }
  }, Number.isFinite(delay) && delay > 0 ? delay : 8000);
  timers.set(order.id, timer.unref());
}

export async function recoverActiveOrders() {
  const { rows } = await pool.query<Pick<Order, "id" | "user_id" | "status">>(
    "SELECT id, user_id, status FROM orders WHERE status = ANY($1::text[])", [activeStatuses],
  );
  for (const order of rows) scheduleOrder(order);
}

export function stopAllTimers() {
  for (const timer of timers.values()) clearTimeout(timer);
  timers.clear();
}
