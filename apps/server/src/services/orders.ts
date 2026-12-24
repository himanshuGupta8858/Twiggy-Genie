import type { Dish, OrderStatus } from "@twiggy/shared";

export type CartLine = Pick<Dish, "name" | "veg_type" | "jain_friendly" | "spice_level" | "allergens" | "prep_minutes"> & {
  dish_id: string;
  quantity: number;
  unit_price: number;
  line_total: number;
};

export type Order = {
  id: string;
  user_id: string;
  restaurant_id: string;
  confirmation_id: string;
  status: OrderStatus;
  delivery_address: string;
  items_snapshot: CartLine[];
  subtotal: number;
  delivery_fee: number;
  taxes: number;
  total: number;
  eta_minutes: number;
  cancel_reason: string | null;
  status_history: { status: OrderStatus; at: string }[];
  created_at: Date;
  updated_at: Date;
};

export function orderView({ items_snapshot, ...order }: Order) {
  const finished = order.status === "CANCELLED" || order.status === "DELIVERED";
  const elapsed = (Date.now() - order.created_at.getTime()) / 60_000;
  const eta_remaining_minutes = finished ? 0 : Math.max(0, Math.ceil(order.eta_minutes - elapsed));
  return { ...order, order_id: order.id, items: items_snapshot, eta_remaining_minutes };
}
