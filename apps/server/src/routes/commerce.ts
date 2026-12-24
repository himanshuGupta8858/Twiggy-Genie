import { Router } from "express";
import { z } from "zod";
import { requireAuth } from "../middleware/auth.js";
import {
  cancelOrder, clearCart, getRestaurantMenu, listOrders, mutateCart, placeOrder, previewOrder,
  searchRestaurants, trackOrder, viewCart,
} from "../services/commerce.js";

export const commerceRoutes = Router();

// HTTP also accepts the snake_case field names used in the problem statement.
// Keep a single set of names inside the services, and reject ambiguous duplicates.
const aliases = {
  dish_id: "dishId", replace_cart: "replaceCart", delivery_address: "deliveryAddress",
  confirmation_id: "confirmationId", confirm_high_value: "confirmHighValue",
};
function body(input: unknown) {
  const value = z.record(z.string(), z.unknown()).parse(input ?? {});
  for (const [alias, key] of Object.entries(aliases)) {
    if (!Object.hasOwn(value, alias)) continue;
    if (Object.hasOwn(value, key)) throw new z.ZodError([
      { code: "custom", path: [alias], message: `Supply only one of ${alias} and ${key}.` },
    ]);
    value[key] = value[alias];
    delete value[alias];
  }
  return value;
}

commerceRoutes.get("/restaurants", requireAuth, async (req, res) => {
  res.json({ restaurants: await searchRestaurants(req.user, req.query) });
});
commerceRoutes.get<{ id: string }>("/restaurants/:id/menu", requireAuth, async (req, res) => {
  res.json(await getRestaurantMenu(req.user, req.params.id, req.query));
});
commerceRoutes.get("/cart", requireAuth, async (req, res) => res.json(await viewCart(req.user)));
commerceRoutes.delete("/cart", requireAuth, async (req, res) => res.json(await clearCart(req.user)));
commerceRoutes.post("/cart/items", requireAuth, async (req, res) => {
  const input = body(req.body);
  res.json(await mutateCart(req.user, {
    ...input, dishId: z.string().parse(input.dishId), quantity: z.number().parse(input.quantity),
  }));
});
commerceRoutes.post("/orders/preview", requireAuth, async (req, res) => res.json(await previewOrder(req.user, body(req.body))));
commerceRoutes.post("/orders", requireAuth, async (req, res) => res.status(201).json(await placeOrder(req.user, body(req.body))));
commerceRoutes.get("/orders", requireAuth, async (req, res) => res.json({ orders: await listOrders(req.user) }));
commerceRoutes.get<{ id: string }>("/orders/:id", requireAuth, async (req, res) => res.json(await trackOrder(req.user, req.params.id)));
commerceRoutes.post<{ id: string }>("/orders/:id/cancel", requireAuth, async (req, res) => {
  const { reason } = z.strictObject({ reason: z.string().optional() }).parse(req.body ?? {});
  res.json(await cancelOrder(req.user, req.params.id, reason));
});
