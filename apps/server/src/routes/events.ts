import { Router, type Response } from "express";
import { requireStreamAuth } from "../middleware/auth.js";
import { trackOrder } from "../services/commerce.js";
import { subscribe } from "../services/orderSimulator.js";
import type { Order } from "../services/orders.js";

export const eventRoutes = Router();

function stream(res: Response, userId: string, current?: Pick<Order, "id" | "status" | "updated_at">) {
  if (res.destroyed) return;
  res.set({
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache, no-transform",
    "X-Accel-Buffering": "no",
  });
  const send = (order: Pick<Order, "id" | "status" | "updated_at">) => {
    if (current && current.id !== order.id) return;
    const event = { order_id: order.id, status: order.status, at: order.updated_at };
    res.write(`event: order_status\ndata: ${JSON.stringify(event)}\n\n`);
  };
  const unsubscribe = subscribe(userId, send);
  const ping = setInterval(() => res.write(": keepalive\n\n"), 15000);
  res.once("close", () => {
    clearInterval(ping);
    unsubscribe();
  });
  res.write(": connected\n\n");
  if (current) send(current);
}

eventRoutes.get("/events", requireStreamAuth, (req, res) => stream(res, req.user.id));
eventRoutes.get<{ id: string }>("/orders/:id/stream", requireStreamAuth, async (req, res) => {
  const order = await trackOrder(req.user, req.params.id);
  stream(res, req.user.id, order);
});
