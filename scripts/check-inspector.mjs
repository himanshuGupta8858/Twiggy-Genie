import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { dirname, join } from "node:path";
import assert from "node:assert/strict";
import { withDemo } from "./demo-session.mjs";

const npm = process.env.npm_execpath || join(dirname(process.execPath), "node_modules/npm/bin/npm-cli.js");
await withDemo(async ({ origin, token }) => {
  async function inspector(method, extra = []) {
    // Limit the CLI to its own environment and the disposable account. Never print its command on error.
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
      !/^(DATABASE_URL|AUTH_SECRET|PGOPTIONS|GOOGLE_.*|LLM_.*)$/i.test(key)));
    const { stdout } = await promisify(execFile)(process.execPath, [npm, "exec", "--yes",
      "--package=@modelcontextprotocol/inspector@2.13.0", "--", "mcp-inspector", "--cli", origin + "/mcp",
      "--transport", "http", "--header", "Authorization: Bearer " + token, "--method", method,
      "--format", "json", ...extra], { env, windowsHide: true, timeout: 120000 }).catch(error => {
        throw new Error("Inspector " + method + " failed, exit " + error.code);
      });
    try { return JSON.parse(stdout); } catch { throw new Error("Expected JSON from Inspector"); }
  }
  const list = await inspector("tools/list");
  const tools = list.tools ?? list.result?.tools;
  assert.equal(tools?.length, 8, Object.keys(list).join(","));
  const flags = tools.find(t => t.name === "get_menu")?.inputSchema.properties;
  assert.equal(flags?.include_unsafe?.type, "boolean");
  assert.equal(flags?.safe_only?.type, "boolean");
  console.log("Inspector 2.13.0 · tools/list ·", tools.map(t => t.name).join(", "));
  async function call(name, args) {
    const value = await inspector("tools/call", ["--tool-name", name, "--tool-args-json", JSON.stringify(args)]);
    const result = value.result ?? value;
    return result.structuredContent ?? (result.content ? JSON.parse(result.content[0].text) : result);
  }
  const search = await call("search_restaurants", { veg_only: true, min_spice: 4, max_price: 300, max_eta_minutes: 30 });
  const match = search.restaurants?.[0];
  assert.ok(match?.safe_dish_count > 0 && match.safe_dish_count === match.matching_safe_dish_count);
  assert.deepEqual(match.matching_dishes, match.sample_safe_dishes);
  const dish = match.matching_dishes[0];
  assert.ok(dish?.is_safe_for_user && dish.eta_minutes <= 30 && dish.price <= 300 && !dish.allergens.includes("peanut"));
  assert.equal(dish.estimated_eta_minutes, dish.eta_minutes);
  console.log("Inspector · search_restaurants ·", search.total_matches, "matches ·", dish.name, "INR", dish.price);
  const menu = await call("get_menu", { restaurant_id: match.id, include_unsafe: false });
  assert.equal(menu.restaurant.eta_minutes, menu.restaurant.travel_minutes);
  assert.ok(menu.dishes.every(d => d.is_safe_for_user && d.estimated_eta_minutes === d.eta_minutes));
  assert.deepEqual(menu.dishes.find(d => d.id === dish.id), dish);
  console.log("Inspector · get_menu · include_unsafe=false ·", menu.dishes.length, "safe dishes · ETA aliases verified");
  const cart = await call("add_to_cart", { dish_id: dish.id, quantity: 1 });
  const preview = await call("preview_order", {});
  assert.ok(preview.confirmation_id && preview.total === cart.total && preview.items[0].dish_id === dish.id);
  console.log("Inspector · add_to_cart → preview_order · INR", preview.total, "· ETA", preview.estimated_eta_minutes, "min · stopped before placement");
});
