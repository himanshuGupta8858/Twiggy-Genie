import { once } from "node:events";
import { createApp } from "./app.js";
import { pool } from "./db/connection.js";
import { ensureSchema } from "./db/migrate.js";
import { seedDatabase } from "./db/seed.js";
import { closeAllMcpSessions } from "./mcp/transport.js";
import { authSecret } from "./services/auth.js";
import { recoverActiveOrders, stopAllTimers } from "./services/orderSimulator.js";

export async function startServer(port = Number(process.env.PORT || 3001)) {
  authSecret();
  await ensureSchema();
  const check = await pool.query("SELECT 1 FROM restaurants LIMIT 1");
  if (!check.rowCount) await seedDatabase();
  await recoverActiveOrders();
  const server = createApp().listen(port);
  await once(server, "listening");
  return server;
}

if (import.meta.main) {
  try {
    const server = await startServer();
    const address = server.address();
    console.log("Twiggy API listening on port", typeof address === "object" && address?.port);
    const shutdown = () => {
      stopAllTimers();
      server.close(() => void closeAllMcpSessions().finally(() => pool.end()));
      server.closeAllConnections();
    };
    process.once("SIGINT", shutdown);
    process.once("SIGTERM", shutdown);
  } catch (error) {
    stopAllTimers();
    await pool.end();
    throw error;
  }
}
