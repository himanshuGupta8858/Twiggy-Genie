import { randomUUID } from "node:crypto";
import { z } from "zod";
import { pool } from "../db/connection.js";
import { transaction } from "../db/transaction.js";
import { AppError } from "../errors.js";
import type { User } from "./auth.js";
import { assertSafe, emptyCart, lockCart, readCart } from "./cart.js";
import { assertRestaurantOpen, computeCartHash, HIGH_VALUE_THRESHOLD } from "./guardrails.js";
import { activeStatuses, publishOrder, syncOrderStage } from "./orderSimulator.js";
import { orderView, type Order } from "./orders.js";

export { searchRestaurants, getRestaurantMenu } from "./catalog.js";
export { clearCart, mutateCart, viewCart } from "./cart.js";

const previewInput = z.strictObject({ deliveryAddress: z.string().trim().min(1).max(1000).optional() });

export async function previewOrder(user: User, input: z.input<typeof previewInput> = {}) {
  const { deliveryAddress } = previewInput.parse(input);
  return transaction(async (client) => {
    const ctx = await lockCart(client, user.id);
    const cart = await readCart(ctx);
    if (!cart.restaurant || !cart.items.length) throw new AppError(400, "EMPTY_CART", "Your cart is empty.");
    assertRestaurantOpen(cart.restaurant);
    assertSafe(cart.items, ctx.user);
    const address = deliveryAddress ?? ctx.user.address;
    const hash = computeCartHash(cart.restaurant.id, cart.items, address);
    const id = `CONF-${randomUUID()}`;
    const result = await client.query<{ expires_at: Date }>(
      `INSERT INTO order_confirmations
       (id, user_id, restaurant_id, cart_hash, delivery_address, items_snapshot, subtotal, total,
        requires_high_value_confirm, expires_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$7,$8,clock_timestamp() + INTERVAL '10 minutes') RETURNING expires_at`,
      [id, user.id, cart.restaurant.id, hash, address, JSON.stringify(cart.items), cart.total, cart.exceeds_2000_limit],
    );
    // The cart lock serializes previews, including address-only changes. Only
    // the most recent one may authorize checkout, even for identical items.
    await client.query("UPDATE carts SET current_confirmation_id = $1 WHERE id = $2", [id, ctx.cart.id]);
    const warnings: string[] = [];
    if (cart.exceeds_budget) warnings.push(`Order exceeds your budget of ₹${cart.user_budget}.`);
    if (cart.exceeds_2000_limit) warnings.push("Orders above ₹2,000 require explicit re-confirmation.");
    return {
      confirmation_id: id, expires_at: result.rows[0]!.expires_at,
      restaurant_id: cart.restaurant.id, restaurant_name: cart.restaurant.name, delivery_address: address,
      items: cart.items, subtotal: cart.subtotal, delivery_fee: cart.delivery_fee, taxes: cart.taxes,
      total: cart.total, estimated_eta_minutes: cart.estimated_eta_minutes,
      user_budget: cart.user_budget, budget_exceeded: cart.exceeds_budget,
      requires_high_value_confirmation: cart.exceeds_2000_limit, warnings,
    };
  });
}

type Confirmation = {
  id: string;
  restaurant_id: string;
  cart_hash: string;
  delivery_address: string;
  total: number;
  used_at: Date | null;
  expired: boolean;
};

const orderInput = z.strictObject({ confirmationId: z.string().optional(), confirmHighValue: z.boolean().optional() });
const invalidConfirmation = () => new AppError(400, "INVALID_CONFIRMATION", "A valid order preview is required.");
const expiredConfirmation = () => new AppError(400, "CONFIRMATION_EXPIRED", "Preview expired. Request a new preview.");

export async function placeOrder(user: User, input: z.input<typeof orderInput>) {
  const { confirmationId, confirmHighValue } = orderInput.parse(input);
  if (!confirmationId) throw invalidConfirmation();
  const order = await transaction(async (client) => {
    const row = (await client.query<Confirmation>(
      `SELECT id, restaurant_id, cart_hash, delivery_address, total, used_at, expires_at <= clock_timestamp() AS expired
       FROM order_confirmations WHERE id = $1 AND user_id = $2 FOR UPDATE`, [confirmationId, user.id],
    )).rows[0];
    if (!row) throw invalidConfirmation();
    if (row.used_at) throw new AppError(409, "CONFIRMATION_ALREADY_USED", "This preview has already been used.");
    if (row.expired) throw expiredConfirmation();

    const ctx = await lockCart(client, user.id);
    const cart = await readCart(ctx);
    if (ctx.cart.current_confirmation_id !== confirmationId ||
        !cart.items.length || !cart.restaurant || row.restaurant_id !== cart.restaurant.id
      || computeCartHash(cart.restaurant.id, cart.items, row.delivery_address) !== row.cart_hash
      || cart.total !== row.total) {
      throw new AppError(409, "CART_MODIFIED", "Your cart, price or preview changed. Review the latest preview.");
    }
    assertRestaurantOpen(cart.restaurant);
    assertSafe(cart.items, ctx.user);
    if (row.total > HIGH_VALUE_THRESHOLD && confirmHighValue !== true) {
      throw new AppError(409, "HIGH_VALUE_CONFIRMATION_REQUIRED",
        "Order total exceeds ₹2,000 and requires explicit user re-confirmation.",
        { total: row.total, threshold: HIGH_VALUE_THRESHOLD });
    }

    // Recheck expiry after waiting for locks. Any later failure also rolls back consumption.
    const used = await client.query(
      "UPDATE order_confirmations SET used_at = NOW() WHERE id = $1 AND expires_at > clock_timestamp()", [row.id],
    );
    if (!used.rowCount) throw expiredConfirmation();
    const created = await client.query<Order>(
      `INSERT INTO orders
       (id, user_id, restaurant_id, confirmation_id, status, delivery_address, items_snapshot,
        subtotal, delivery_fee, taxes, total, eta_minutes, status_history)
       SELECT $1, user_id, restaurant_id, id, 'PLACED', delivery_address, items_snapshot,
              subtotal, delivery_fee, taxes, total, $2,
              jsonb_build_array(jsonb_build_object('status', 'PLACED', 'at', NOW()))
       FROM order_confirmations WHERE id = $3 RETURNING *`,
      [`ORD-${randomUUID()}`, cart.estimated_eta_minutes, row.id],
    );
    await emptyCart(ctx);
    return created.rows[0]!;
  });
  publishOrder(order);
  return orderView(order);
}

export async function listOrders(user: User) {
  const { rows } = await pool.query<Order>(
    "SELECT * FROM orders WHERE user_id = $1 ORDER BY created_at DESC, id DESC", [user.id],
  );
  return Promise.all(rows.map(async order =>
    orderView(activeStatuses.includes(order.status) ? await syncOrderStage(order) : order)));
}

export async function trackOrder(user: User, orderId?: string) {
  const { rows } = await pool.query<Order>(
    `SELECT * FROM orders WHERE user_id = $1 AND
      (CASE WHEN $2::text IS NULL THEN status = ANY($3::text[]) ELSE id = $2 END)
     ORDER BY created_at DESC, id DESC`, [user.id, orderId, activeStatuses],
  );
  for (const row of rows) {
    const current = activeStatuses.includes(row.status) ? await syncOrderStage(row) : row;
    if (orderId !== undefined || activeStatuses.includes(current.status)) return orderView(current);
  }
  throw new AppError(404, "ORDER_NOT_FOUND", "Order not found.");
}

export async function cancelOrder(user: User, orderId: string, reason?: string) {
  const note = z.string().trim().max(1000).optional().parse(reason);
  const order = await syncOrderStage({ id: orderId, user_id: user.id }, { reason: note });
  return orderView(order);
}
