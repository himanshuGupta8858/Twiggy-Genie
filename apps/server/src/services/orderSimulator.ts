import { EventEmitter } from "node:events";
import type { OrderStatus } from "@twiggy/shared";
import { pool } from "../db/connection.js";
import { transaction } from "../db/transaction.js";
import { AppError } from "../errors.js";
import type { Order } from "./orders.js";
import { closeOrderPubSub, notifyOrders, startOrderPubSub } from "./orderPubSub.js";

const next: Partial<Record<OrderStatus, OrderStatus>> = {
  PLACED: "ACCEPTED", ACCEPTED: "PREPARING", PREPARING: "OUT_FOR_DELIVERY", OUT_FOR_DELIVERY: "DELIVERED",
};
export const activeStatuses = Object.keys(next);
const timers = new Map<string, NodeJS.Timeout>();
const events = new EventEmitter();
let generation = 0;

export function subscribe(userId: string, listener: (order: Order) => void) {
  events.on(userId, listener);
  return () => events.off(userId, listener);
}

function stepMs() {
  const step = Number(process.env.ORDER_STEP_MS);
  return Number.isSafeInteger(step) && step > 0 ? step : 8000;
}

function stageTime(order: Order) {
  const time = Date.parse(order.status_history.at(-1)?.at ?? "");
  return Number.isFinite(time) ? time : order.updated_at.getTime();
}

function emit(order: Order) {
  events.emit(order.user_id, order);
}

function publish(changes: Order[]) {
  if (!changes.length) return;
  for (const change of changes) emit(change);
  notifyOrders(changes);
}

export function publishOrder(order: Order) {
  publish([order]);
  scheduleOrder(order, Date.now());
}

// Serialize reads, timers and cancellation on the same row. Write every due
// stage at its original deadline so a late wake never resets the next interval.
export async function syncOrderStage(
  ref: Pick<Order, "id" | "user_id">, cancellation?: { reason?: string },
): Promise<Order> {
  const epoch = generation;
  const step = stepMs();
  const { current, changes, now } = await transaction(async client => {
    const locked = await client.query<Order>(
      "SELECT * FROM orders WHERE id = $1 AND user_id = $2 FOR UPDATE", [ref.id, ref.user_id]);
    if (!locked.rows[0]) throw new AppError(404, "ORDER_NOT_FOUND", "Order not found.");
    let current: Order = locked.rows[0];
    const now = (await client.query<{ at: Date }>("SELECT clock_timestamp() AS at")).rows[0]!.at.getTime();
    const changes: Order[] = [];
    let due = stageTime(current) + step;
    while (next[current.status]) {
      const cancel = due > now && cancellation !== undefined && current.status !== "OUT_FOR_DELIVERY";
      if (due > now && !cancel) break;
      const status = cancel ? "CANCELLED" : next[current.status]!;
      const at = new Date(cancel ? now : due);
      const update = await client.query<Order>(
        `UPDATE orders SET status = $4, updated_at = $5, cancel_reason = $6,
           status_history = status_history || jsonb_build_array(jsonb_build_object('status', $4::text, 'at', $5::timestamptz))
         WHERE id = $1 AND user_id = $2 AND status = $3 RETURNING *`,
        [ref.id, ref.user_id, current.status, status, at, cancel ? cancellation?.reason ?? null : null]);
      if (!update.rows[0]) throw new Error("Locked order changed unexpectedly");
      current = update.rows[0];
      changes.push(current);
      due += step;
    }
    return { current, changes, now };
  });
  if (epoch === generation) {
    publish(changes);
    scheduleOrder(current, now);
  }
  // A rejected cancellation must still commit any catch-up above.
  if (cancellation && changes.at(-1)?.status !== "CANCELLED") {
    throw new AppError(409, "ORDER_NOT_CANCELLABLE", "This order can no longer be cancelled.");
  }
  return current;
}

function scheduleOrder(order: Order, now: number, retry = false) {
  clearTimeout(timers.get(order.id));
  timers.delete(order.id);
  if (!next[order.status]) return;
  const delay = retry ? stepMs() : Math.max(1, stageTime(order) + stepMs() - now);
  const epoch = generation;
  const timer = setTimeout(async () => {
    timers.delete(order.id);
    try {
      await syncOrderStage(order);
    } catch (error) {
      if (epoch !== generation || error instanceof AppError || timers.has(order.id)) return;
      console.error("Order transition failed. Retrying.", order.id);
      scheduleOrder(order, Date.now(), true);
    }
  }, Math.min(delay, 2_147_483_647));
  timers.set(order.id, timer.unref());
}

export async function recoverActiveOrders() {
  await startOrderPubSub(emit);
  const { rows } = await pool.query<Pick<Order, "id" | "user_id">>(
    "SELECT id, user_id FROM orders WHERE status = ANY($1::text[])", [activeStatuses],
  );
  for (const order of rows) await syncOrderStage(order);
}

export function stopAllTimers() {
  generation++;
  for (const timer of timers.values()) clearTimeout(timer);
  timers.clear();
  return closeOrderPubSub();
}
