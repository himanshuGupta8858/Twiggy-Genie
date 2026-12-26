import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { z } from "zod";
import { calculateEtaMinutes, type Dish, type Restaurant } from "@twiggy/shared";
import { transaction } from "../db/transaction.js";
import { AppError } from "../errors.js";
import { userColumns, type User } from "./auth.js";
import { assertRestaurantOpen, getDishSafetyViolations, HIGH_VALUE_THRESHOLD } from "./guardrails.js";
import type { CartLine } from "./orders.js";

type CartRow = { id: string; restaurant_id: string | null; current_confirmation_id: string | null };
type Context = { client: PoolClient; cart: CartRow; user: User };

// All reads, edits and checkout use the same lock order. Re-read the profile after
// waiting for the cart so a preference change is enforced even on a queued request.
export async function lockCart(client: PoolClient, userId: string): Promise<Context> {
  const cart = (await client.query<CartRow>(
    "SELECT id, restaurant_id, current_confirmation_id FROM carts WHERE user_id = $1 FOR UPDATE", [userId],
  )).rows[0];
  if (!cart) throw new AppError(404, "CART_NOT_FOUND", "Cart not found.");
  const user = (await client.query<User>(
    `SELECT ${userColumns} FROM users WHERE id = $1 FOR SHARE`, [userId],
  )).rows[0];
  if (!user) throw new AppError(401, "UNAUTHORIZED", "User no longer exists.");
  return { client, cart, user };
}

async function loadRestaurant(client: PoolClient, id: string) {
  const result = await client.query<Pick<Restaurant, "id" | "name" | "city" | "lat" | "lng" | "is_open">>(
    "SELECT id, name, city, lat, lng, is_open FROM restaurants WHERE id = $1 FOR SHARE", [id],
  );
  if (!result.rows[0]) throw new AppError(404, "RESTAURANT_NOT_FOUND", "Restaurant not found.");
  return result.rows[0];
}

export async function readCart({ client, cart, user }: Context) {
  const restaurant = cart.restaurant_id ? await loadRestaurant(client, cart.restaurant_id) : null;
  const result = await client.query<Dish & { quantity: number }>(
    `SELECT d.*, ci.quantity FROM cart_items ci JOIN dishes d ON d.id = ci.dish_id
     WHERE ci.cart_id = $1 ORDER BY d.id FOR SHARE OF d`, [cart.id],
  );
  const items: CartLine[] = result.rows.map((dish) => ({
    dish_id: dish.id, name: dish.name, quantity: dish.quantity,
    unit_price: dish.price, line_total: dish.quantity * dish.price,
    veg_type: dish.veg_type, jain_friendly: dish.jain_friendly, spice_level: dish.spice_level,
    allergens: dish.allergens, prep_minutes: dish.prep_minutes,
  }));
  const subtotal = items.reduce((total, line) => total + line.line_total, 0);
  if (subtotal > 2147483647) throw new AppError(400, "CART_TOO_LARGE", "Cart total exceeds the supported range.");
  const prep = Math.max(0, ...items.map((line) => line.prep_minutes));
  return {
    restaurant, restaurant_id: cart.restaurant_id, items,
    subtotal, delivery_fee: 0, taxes: 0, total: subtotal,
    estimated_eta_minutes: restaurant && items.length
      ? calculateEtaMinutes(prep, user.lat, user.lng, restaurant.lat, restaurant.lng) : 0,
    user_budget: user.budget, exceeds_budget: subtotal > user.budget,
    exceeds_2000_limit: subtotal > HIGH_VALUE_THRESHOLD,
  };
}

export function assertSafe(items: Array<Pick<CartLine, "allergens" | "jain_friendly" | "veg_type">>, user: User) {
  const violations = items.flatMap((item) => getDishSafetyViolations(item, user));
  const first = violations[0];
  if (first) throw new AppError(400, first.code, first.message, { violations });
}

async function setRestaurant({ client, cart }: Context, restaurantId: string | null) {
  // Invalidate on every edit, including a clear followed by rebuilding the same lines.
  await client.query("UPDATE carts SET restaurant_id = $2, current_confirmation_id = NULL, updated_at = NOW() WHERE id = $1",
    [cart.id, restaurantId]);
  cart.restaurant_id = restaurantId;
  cart.current_confirmation_id = null;
}

export async function emptyCart(ctx: Context) {
  await ctx.client.query("DELETE FROM cart_items WHERE cart_id = $1", [ctx.cart.id]);
  await setRestaurant(ctx, null);
}

export function viewCart(user: User) {
  return transaction(async (client) => readCart(await lockCart(client, user.id)));
}

export function clearCart(user: User) {
  return transaction(async (client) => {
    const ctx = await lockCart(client, user.id);
    await emptyCart(ctx);
    return readCart(ctx);
  });
}

const mutation = z.strictObject({
  dishId: z.string().trim().min(1),
  quantity: z.int().min(0).max(2147483647),
  mode: z.enum(["add", "set", "remove"]).default("add"),
  replaceCart: z.boolean().default(false),
});

export function mutateCart(user: User, input: z.input<typeof mutation>) {
  return transaction(async client => mutateLockedCart(await lockCart(client, user.id), input));
}

// Group imports hold this same cart lock across every participant's changes.
export async function mutateLockedCart(ctx: Context, input: z.input<typeof mutation>) {
  const { client, cart } = ctx;
  const { dishId, quantity, mode, replaceCart } = mutation.parse(input);
  if (mode === "remove" || (mode === "set" && quantity === 0)) {
    await client.query("DELETE FROM cart_items WHERE cart_id = $1 AND dish_id = $2", [cart.id, dishId]);
    const remaining = await client.query("SELECT 1 FROM cart_items WHERE cart_id = $1 LIMIT 1", [cart.id]);
    await setRestaurant(ctx, remaining.rowCount ? cart.restaurant_id : null);
    return readCart(ctx);
  }
  if (quantity < 1) throw new AppError(400, "INVALID_QUANTITY", "Quantity must be positive.");
  const dish = (await client.query<Dish>("SELECT * FROM dishes WHERE id = $1 FOR SHARE", [dishId])).rows[0];
  if (!dish) throw new AppError(404, "DISH_NOT_FOUND", "Dish not found.");
  assertRestaurantOpen(await loadRestaurant(client, dish.restaurant_id));
  assertSafe([dish], ctx.user);
  if (cart.restaurant_id && cart.restaurant_id !== dish.restaurant_id) {
    if (!replaceCart) throw new AppError(409, "MIXED_RESTAURANT_CART", "The cart contains items from another restaurant.");
    await emptyCart(ctx);
  }
  if (quantity * dish.price > 2147483647) throw new AppError(400, "INVALID_QUANTITY", "Quantity is too large.");
  await client.query(
    `INSERT INTO cart_items (id, cart_id, dish_id, quantity) VALUES ($1,$2,$3,$4)
     ON CONFLICT (cart_id, dish_id) DO UPDATE SET quantity =
       CASE WHEN $5 THEN EXCLUDED.quantity ELSE cart_items.quantity + EXCLUDED.quantity END`,
    [randomUUID(), cart.id, dishId, quantity, mode === "set"],
  );
  await setRestaurant(ctx, dish.restaurant_id);
  return readCart(ctx);
}
