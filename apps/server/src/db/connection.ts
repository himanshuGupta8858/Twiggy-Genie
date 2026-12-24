import { existsSync } from "node:fs";
import { loadEnvFile } from "node:process";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";

// src/db and dist/db have the same depth relative to the repository root.
const envFile = new URL("../../../../.env", import.meta.url);
if (existsSync(envFile)) loadEnvFile(envFile);
if (!process.env.DATABASE_URL) {
  throw new Error("Set DATABASE_URL or copy .env.example to .env at the repository root.");
}

export const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  connectionTimeoutMillis: 10_000,
});
export const db = drizzle(pool);
