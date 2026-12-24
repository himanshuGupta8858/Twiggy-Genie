import { Router } from "express";
import { requireAuth } from "../middleware/auth.js";
import { createEvalToken, login, patchProfile, signup } from "../services/auth.js";

export const authRoutes = Router();
authRoutes.post("/auth/signup", async (req, res) => res.status(201).json(await signup(req.body)));
authRoutes.post("/auth/login", async (req, res) => res.json(await login(req.body)));
authRoutes.post("/eval/token", async (req, res) => res.json(await createEvalToken(req.body)));
authRoutes.get("/profile", requireAuth, (req, res) => res.json({ user: req.user }));
authRoutes.patch("/profile", requireAuth, async (req, res) => {
  res.json({ user: await patchProfile(req.user, req.body) });
});
