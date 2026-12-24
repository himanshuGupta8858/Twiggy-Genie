import { randomInt, randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { calculateEtaMinutes, type Dish, type Restaurant } from "@twiggy/shared";
import { transaction } from "../db/transaction.js";
import { AppError } from "../errors.js";
import type { User } from "./auth.js";
import { lockCart, mutateLockedCart, readCart } from "./cart.js";
import { assertRestaurantOpen, getDishSafetyViolations } from "./guardrails.js";

type Group = {
  id: string; code: string; host_user_id: string; restaurant_id: string | null; status: "OPEN" | "IMPORTED";
} & Pick<User, "city" | "diet" | "allergens" | "lat" | "lng"> & { host_name: string };
type RestaurantInfo = Pick<Restaurant, "id" | "city" | "name" | "cuisine" | "is_open" | "rating" | "lat" | "lng">;
type Item = { participant_name: string; dish_id: string; quantity: number; mode: "set" | "add" | "remove" };
const restaurantFields = "id, name, cuisine, city, is_open, rating, lat, lng";
const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

async function loadGroup(client: PoolClient, code: string, write = false) {
  const { rows } = await client.query<Group>(
    `SELECT g.*, u.name AS host_name, u.city, u.diet, u.allergens, u.lat, u.lng
     FROM group_orders g JOIN users u ON u.id = g.host_user_id
     WHERE g.code = $1 FOR ${write ? "UPDATE" : "SHARE"} OF g`, [code]);
  if (!rows[0]) throw new AppError(404, "GROUP_NOT_FOUND", "Group link not found.");
  return rows[0];
}

function assertOpen(group: Group) {
  if (group.status !== "OPEN") throw new AppError(409, "GROUP_CLOSED", "The host has already imported this group.");
}

async function restaurantFor(client: PoolClient, id: string, city: string) {
  const { rows } = await client.query<RestaurantInfo>(
    `SELECT ${restaurantFields} FROM restaurants WHERE id = $1 FOR SHARE`, [id]);
  const restaurant = rows[0];
  if (!restaurant) throw new AppError(404, "RESTAURANT_NOT_FOUND", "Restaurant not found.");
  assertRestaurantOpen(restaurant);
  if (restaurant.city !== city) throw new AppError(409, "CITY_MISMATCH", "Choose a restaurant in the host's city.");
  return restaurant;
}

async function groupItems(client: PoolClient, group: Group) {
  const { rows } = await client.query<Dish & { participant_name: string; quantity: number }>(
    `SELECT d.*, i.participant_name, i.quantity FROM group_order_items i JOIN dishes d ON i.dish_id = d.id
     WHERE i.group_order_id = $1 ORDER BY i.created_at, i.id FOR SHARE OF d`, [group.id]);
  return rows;
}

async function view(client: PoolClient, group: Group, candidate?: string) {
  // A public link exposes only the display name and compatibility, never the host's account or address.
  const { code, host_name, city, status, restaurant_id } = group;
  const restaurants = (await client.query<RestaurantInfo>(
    `SELECT ${restaurantFields} FROM restaurants
     WHERE ($1::text IS NULL AND city = $2 AND is_open) OR id = $1 ORDER BY rating DESC, id`,
    [restaurant_id, city])).rows;
  const selected = restaurants.find(r => r.id === (restaurant_id ?? candidate));
  const menu = selected ? (await client.query<Dish>(
    "SELECT * FROM dishes WHERE restaurant_id = $1 ORDER BY id", [selected.id])).rows.map(d => ({
      ...d, is_safe_for_host: !getDishSafetyViolations(d, group).length,
      eta_minutes: calculateEtaMinutes(d.prep_minutes, group.lat, group.lng, selected.lat, selected.lng),
    })) : [];
  const items = (await groupItems(client, group)).map(d => ({
    participant_name: d.participant_name, quantity: d.quantity, dish_id: d.id, name: d.name,
    unit_price: d.price, line_total: d.price * d.quantity, is_safe_for_host: !getDishSafetyViolations(d, group).length,
  }));
  return {
    code, status, host_name, city, restaurant: restaurant_id ? selected : null,
    restaurants: restaurant_id ? [] : restaurants, menu, items,
    subtotal: items.reduce((sum, item) => sum + item.line_total, 0),
    participant_count: new Set(items.map(item => item.participant_name)).size,
  };
}

export function groupView(code: string, candidate?: string) {
  return transaction(async client => view(client, await loadGroup(client, code), candidate));
}

export function createGroup(host: User, restaurantId?: string | null) {
  return transaction(async client => {
    const ctx = await lockCart(client, host.id);
    const id = restaurantId ?? ctx.cart.restaurant_id;
    if (id) await restaurantFor(client, id, ctx.user.city);
    for (let attempt = 0; attempt < 10; attempt++) {
      const code = "TWIG-" + Array.from({ length: 4 }, () => alphabet[randomInt(alphabet.length)]).join("");
      const inserted = await client.query(
        `INSERT INTO group_orders (id, code, host_user_id, restaurant_id, status)
         VALUES ($1,$2,$3,$4,'OPEN') ON CONFLICT (code) DO NOTHING`, [randomUUID(), code, host.id, id]);
      if (inserted.rowCount) return { code, share_path: "/group/" + code, group: await view(client, await loadGroup(client, code)) };
    }
    throw new AppError(503, "GROUP_CODE_ERROR", "Could not create a group link. Try again.");
  });
}

export function changeGroup(code: string, item: Item) {
  return transaction(async client => {
    // Serialize the first restaurant choice, participant edits and final import on one row.
    const group = await loadGroup(client, code, true);
    assertOpen(group);
    const { participant_name, dish_id, quantity, mode } = item;
    const dish = (await client.query<Dish>("SELECT * FROM dishes WHERE id = $1 FOR SHARE", [dish_id])).rows[0];
    if (!dish) throw new AppError(404, "DISH_NOT_FOUND", "Dish not found.");
    await restaurantFor(client, dish.restaurant_id, group.city);
    if (group.restaurant_id && group.restaurant_id !== dish.restaurant_id) {
      throw new AppError(409, "MIXED_RESTAURANT_GROUP", "The group has chosen a different restaurant.");
    }
    const prior = await client.query<{ id: string; quantity: number }>(
      "SELECT id, quantity FROM group_order_items WHERE group_order_id=$1 AND participant_name=$2 AND dish_id=$3",
      [group.id, participant_name, dish_id]);
    const row = prior.rows[0];
    if (mode === "add" && !quantity) throw new AppError(400, "INVALID_QUANTITY", "Choose at least one portion.");
    const count = mode === "remove" ? 0 : quantity + (mode === "add" ? row?.quantity ?? 0 : 0);
    if (count * dish.price > 2147483647) throw new AppError(400, "INVALID_QUANTITY", "Too many portions.");
    if (!group.restaurant_id && count) {
      group.restaurant_id = dish.restaurant_id;
      await client.query("UPDATE group_orders SET restaurant_id=$1 WHERE id=$2", [dish.restaurant_id, group.id]);
    }
    if (row && !count) await client.query("DELETE FROM group_order_items WHERE id=$1", [row.id]);
    else if (row) await client.query("UPDATE group_order_items SET quantity=$1 WHERE id=$2", [count, row.id]);
    else if (count) await client.query(
      `INSERT INTO group_order_items (id, group_order_id, participant_name, dish_id, quantity)
       VALUES ($1,$2,$3,$4,$5)`, [randomUUID(), group.id, participant_name, dish_id, count]);
    return view(client, group);
  });
}

export async function importGroup(code: string, userId: string) {
  return transaction(async client => {
    const group = await loadGroup(client, code, true);
    if (group.host_user_id !== userId) throw new AppError(403, "FORBIDDEN", "Only the host can import this group.");
    assertOpen(group);
    const ctx = await lockCart(client, userId);
    const lines = await groupItems(client, group);
    if (!lines.length || !group.restaurant_id) throw new AppError(409, "EMPTY_GROUP", "The group is empty.");
    await restaurantFor(client, group.restaurant_id, ctx.user.city);
    const imported_items = [], skipped_unsafe_items = [];
    for (const dish of lines) {
      if (dish.restaurant_id !== group.restaurant_id) throw new AppError(409, "MIXED_RESTAURANT_GROUP", "Menu changed.");
      const item = { dish_id: dish.id, name: dish.name, quantity: dish.quantity, participant_name: dish.participant_name };
      const violations = getDishSafetyViolations(dish, ctx.user);
      if (violations.length) {
        skipped_unsafe_items.push({ ...item, violations });
        continue;
      }
      await mutateLockedCart(ctx, { dishId: dish.id, quantity: dish.quantity, mode: "add" });
      imported_items.push(item);
    }
    const cart = await readCart(ctx);
    await client.query("UPDATE group_orders SET status='IMPORTED' WHERE id=$1", [group.id]);
    return { cart, imported_items, skipped_unsafe_items };
  });
}
