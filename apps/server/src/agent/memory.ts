import { pool } from "../db/connection.js";
import type { Order } from "../services/orders.js";

type PastOrder = Pick<Order, "id" | "restaurant_id" | "status" | "items_snapshot" | "total" | "created_at">
  & { restaurant_name: string };

export async function getPreferenceMemory(userId: string) {
  const { rows } = await pool.query<PastOrder>(
    `SELECT id, restaurant_id, status, items_snapshot, total, created_at,
            (SELECT name FROM restaurants WHERE id = orders.restaurant_id) AS restaurant_name
     FROM orders WHERE user_id = $1 AND status <> 'CANCELLED'
     ORDER BY created_at DESC LIMIT 20`, [userId],
  );
  if (!rows.length) return null;
  const restaurants = new Map<string, { id: string; name: string; orders: number }>();
  const dishes = new Map<string, { dish_id: string; name: string; restaurant: string; quantity: number }>();
  let spend = 0, portions = 0, spice = 0;
  for (const row of rows) {
    spend += row.total;
    const rest = restaurants.get(row.restaurant_id) ?? { id: row.restaurant_id, name: row.restaurant_name, orders: 0 };
    rest.orders++;
    restaurants.set(rest.id, rest);
    for (const item of row.items_snapshot) {
      const dish = dishes.get(item.dish_id) ?? {
        dish_id: item.dish_id, name: item.name, restaurant: rest.name, quantity: 0,
      };
      dish.quantity += item.quantity;
      dishes.set(dish.dish_id, dish);
      portions += item.quantity;
      spice += item.spice_level * item.quantity;
    }
  }
  const latest = rows[0]!;
  return {
    order_count: rows.length,
    top_restaurants: [...restaurants.values()].sort((a, b) => b.orders - a.orders).slice(0, 3),
    top_dishes: [...dishes.values()].sort((a, b) => b.quantity - a.quantity).slice(0, 3),
    average_total: Math.round(spend / rows.length),
    typical_spice: portions ? Math.round(spice / portions * 10) / 10 : null,
    latest_order: {
      order_id: latest.id, restaurant: latest.restaurant_name, status: latest.status,
      total: latest.total, created_at: latest.created_at,
    },
  };
}
