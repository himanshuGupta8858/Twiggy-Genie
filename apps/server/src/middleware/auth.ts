import type { RequestHandler } from "express";
import { AppError } from "../errors.js";
import { getUser, verifyToken, type User } from "../services/auth.js";

declare global {
  namespace Express {
    interface Request { user: User }
  }
}

function authenticate(allowEventSource: boolean): RequestHandler {
  return async (req, _res, next) => {
    const header = req.get("Authorization");
    const token = header !== undefined
      ? /^Bearer\s+(\S+)$/i.exec(header)?.[1]
      : allowEventSource && typeof req.query.token === "string" ? req.query.token : undefined;
    const id = token && verifyToken(token);
    const user = id && await getUser(id);
    if (!user) throw new AppError(401, "UNAUTHORIZED", "A valid bearer token is required.");
    req.user = user;
    next();
  };
}

export const requireAuth = authenticate(false);
export const requireStreamAuth = authenticate(true);
