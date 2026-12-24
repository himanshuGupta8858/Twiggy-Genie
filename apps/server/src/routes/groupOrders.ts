import { EventEmitter } from "node:events";
import { Router } from "express";
import { z } from "zod";
import { requireAuth } from "../middleware/auth.js";
import { changeGroup, createGroup, groupView, importGroup } from "../services/groupOrders.js";

export const groupOrderRoutes = Router();
const updates = new EventEmitter();
updates.setMaxListeners(0);
const groupCode = z.string().trim().toUpperCase().regex(/^TWIG-[A-Z0-9]{4}$/);
const restaurant = z.string().regex(/^R\d{3}$/);
const item = z.strictObject({
  participant_name: z.string().trim().min(1).max(80),
  dish_id: z.string().regex(/^D\d{4}$/),
  quantity: z.int().min(0).max(2147483647),
  mode: z.enum(["add", "set", "remove"]).default("add"),
});

groupOrderRoutes.post("/group-orders", requireAuth, async (req, res) => {
  const { restaurant_id } = z.strictObject({ restaurant_id: restaurant.nullish() }).parse(req.body ?? {});
  res.status(201).json(await createGroup(req.user, restaurant_id));
});
groupOrderRoutes.get("/group-orders/:code", async (req, res) => {
  const code = groupCode.parse(req.params.code);
  res.set("Cache-Control", "no-store").json(await groupView(code, restaurant.optional().parse(req.query.restaurant_id)));
});
groupOrderRoutes.get("/group-orders/:code/stream", async (req, res) => {
  const code = groupCode.parse(req.params.code);
  const group = await groupView(code);
  if (res.destroyed) return;
  res.set({ "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no" });
  const notify = (status: string) => {
    res.write(`event: group_updated\ndata: ${JSON.stringify({ code, status })}\n\n`);
  };
  const timer = setInterval(() => res.write(": keepalive\n\n"), 15000);
  res.once("close", () => { updates.off(code, notify); clearInterval(timer); });
  updates.on(code, notify);
  res.write(": connected\n\n");
  if (group.status !== "OPEN") notify(group.status);
});
groupOrderRoutes.post("/group-orders/:code/items", async (req, res) => {
  const code = groupCode.parse(req.params.code);
  const group = await changeGroup(code, item.parse(req.body));
  updates.emit(code, group.status);
  res.json(group);
});
groupOrderRoutes.post("/group-orders/:code/import-to-cart", requireAuth, async (req, res) => {
  const code = groupCode.parse(req.params.code);
  const result = await importGroup(code, req.user.id);
  updates.emit(code, "IMPORTED");
  res.json(result);
});
