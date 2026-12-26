import { sql } from "drizzle-orm";
import { db, pool } from "./connection.js";

export async function ensureSchema(): Promise<void> {
  await db.transaction(async (tx) => {
    // Serialize simultaneous boot and migration attempts until commit.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('twiggy.schema'))`);
    await tx.execute(sql`
      CREATE TABLE IF NOT EXISTS users (
        id UUID PRIMARY KEY,
        email TEXT UNIQUE,
        password_hash TEXT,
        name TEXT NOT NULL,
        city TEXT NOT NULL,
        address TEXT NOT NULL,
        lat DOUBLE PRECISION NOT NULL,
        lng DOUBLE PRECISION NOT NULL,
        diet TEXT NOT NULL,
        allergens JSONB NOT NULL DEFAULT '[]'::jsonb,
        budget INTEGER NOT NULL DEFAULT 500,
        is_eval_user BOOLEAN NOT NULL DEFAULT false,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS mcp_sessions (
        id TEXT PRIMARY KEY,
        user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        expires_at TIMESTAMPTZ NOT NULL
      );
      CREATE INDEX IF NOT EXISTS mcp_sessions_user_idx ON mcp_sessions (user_id);
      CREATE INDEX IF NOT EXISTS mcp_sessions_expiry_idx ON mcp_sessions (expires_at);

      CREATE TABLE IF NOT EXISTS restaurants (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        city TEXT NOT NULL,
        cuisine TEXT NOT NULL,
        description TEXT NOT NULL,
        lat DOUBLE PRECISION NOT NULL,
        lng DOUBLE PRECISION NOT NULL,
        rating DOUBLE PRECISION NOT NULL,
        open_hours TEXT NOT NULL,
        is_open BOOLEAN NOT NULL,
        price_band INTEGER NOT NULL CHECK (price_band BETWEEN 1 AND 4)
      );

      CREATE TABLE IF NOT EXISTS dishes (
        id TEXT PRIMARY KEY,
        restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        veg_type TEXT NOT NULL,
        jain_friendly BOOLEAN NOT NULL,
        spice_level INTEGER NOT NULL CHECK (spice_level BETWEEN 0 AND 5),
        allergens JSONB NOT NULL DEFAULT '[]'::jsonb,
        price INTEGER NOT NULL,
        prep_minutes INTEGER NOT NULL,
        rating DOUBLE PRECISION NOT NULL
      );

      CREATE TABLE IF NOT EXISTS carts (
        id UUID PRIMARY KEY,
        user_id UUID UNIQUE NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        restaurant_id TEXT REFERENCES restaurants(id),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      ALTER TABLE carts ADD COLUMN IF NOT EXISTS current_confirmation_id TEXT;

      CREATE TABLE IF NOT EXISTS cart_items (
        id UUID PRIMARY KEY,
        cart_id UUID NOT NULL REFERENCES carts(id) ON DELETE CASCADE,
        dish_id TEXT NOT NULL REFERENCES dishes(id),
        quantity INTEGER NOT NULL CHECK (quantity > 0),
        UNIQUE (cart_id, dish_id)
      );

      CREATE TABLE IF NOT EXISTS order_confirmations (
        id TEXT PRIMARY KEY,
        user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        restaurant_id TEXT NOT NULL REFERENCES restaurants(id),
        cart_hash TEXT NOT NULL,
        delivery_address TEXT NOT NULL,
        items_snapshot JSONB NOT NULL,
        subtotal INTEGER NOT NULL,
        delivery_fee INTEGER NOT NULL DEFAULT 0,
        taxes INTEGER NOT NULL DEFAULT 0,
        total INTEGER NOT NULL,
        requires_high_value_confirm BOOLEAN NOT NULL DEFAULT false,
        expires_at TIMESTAMPTZ NOT NULL,
        used_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS orders (
        id TEXT PRIMARY KEY,
        user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        restaurant_id TEXT NOT NULL REFERENCES restaurants(id),
        confirmation_id TEXT UNIQUE NOT NULL REFERENCES order_confirmations(id),
        status TEXT NOT NULL,
        delivery_address TEXT NOT NULL,
        items_snapshot JSONB NOT NULL,
        subtotal INTEGER NOT NULL,
        delivery_fee INTEGER NOT NULL DEFAULT 0,
        taxes INTEGER NOT NULL DEFAULT 0,
        total INTEGER NOT NULL,
        eta_minutes INTEGER NOT NULL,
        cancel_reason TEXT,
        status_history JSONB NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS chat_daily_usage (
        day DATE PRIMARY KEY,
        turns INTEGER NOT NULL CHECK (turns >= 0),
        reported_tokens BIGINT NOT NULL DEFAULT 0 CHECK (reported_tokens >= 0)
      );

      CREATE TABLE IF NOT EXISTS chat_messages (
        id UUID PRIMARY KEY,
        user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        session_id TEXT NOT NULL,
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        tool_calls JSONB,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS group_orders (
        id UUID PRIMARY KEY,
        code TEXT UNIQUE NOT NULL,
        host_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        restaurant_id TEXT REFERENCES restaurants(id),
        status TEXT NOT NULL DEFAULT 'OPEN',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS group_order_items (
        id UUID PRIMARY KEY,
        group_order_id UUID NOT NULL REFERENCES group_orders(id) ON DELETE CASCADE,
        participant_name TEXT NOT NULL,
        dish_id TEXT NOT NULL REFERENCES dishes(id),
        quantity INTEGER NOT NULL CHECK (quantity > 0),
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE INDEX IF NOT EXISTS restaurants_city_idx ON restaurants (city);
      CREATE INDEX IF NOT EXISTS group_order_items_group_idx ON group_order_items (group_order_id);
      CREATE INDEX IF NOT EXISTS restaurants_cuisine_idx ON restaurants (cuisine);
      CREATE INDEX IF NOT EXISTS dishes_restaurant_id_idx ON dishes (restaurant_id);
      CREATE INDEX IF NOT EXISTS orders_user_created_idx ON orders (user_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS chat_messages_user_session_created_idx
        ON chat_messages (user_id, session_id, created_at);
    `);
  });
}

if (import.meta.main) {
  try {
    await ensureSchema();
    console.log("Schema ready.");
  } finally {
    await pool.end();
  }
}
