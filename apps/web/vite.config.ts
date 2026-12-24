import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";

const api = "http://127.0.0.1:3001";
export default defineConfig({
  plugins: [tailwindcss()],
  build: {
    rolldownOptions: {
      onLog(level, log, forward) {
        // This bundle is entirely client-side. Lucide's React Server Component marker is redundant.
        if (log.code === "MODULE_LEVEL_DIRECTIVE" && log.message.includes("lucide-react") &&
          log.message.includes("use client")) return;
        forward(level, log);
      },
    },
  },
  server: { proxy: { "/api": api, "/mcp": api } },
});
