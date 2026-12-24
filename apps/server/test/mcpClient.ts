import assert from "node:assert/strict";
import { afterEach } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import type { Diet } from "@twiggy/shared";
import type { z } from "zod";
import { api } from "./testServer.js";
import * as schemas from "../src/mcp/schemas.js";
import { closeAllMcpSessions } from "../src/mcp/transport.js";
import { stopAllTimers } from "../src/services/orderSimulator.js";

const outputs = {
  search_restaurants: schemas.searchOutput,
  get_menu: schemas.menuOutput,
  add_to_cart: schemas.cartOutput,
  view_cart: schemas.cartOutput,
  preview_order: schemas.previewOutput,
  place_order: schemas.orderOutput,
  track_order: schemas.orderOutput,
  cancel_order: schemas.orderOutput,
};
export type Tool = keyof typeof outputs;
export type Args = Record<string, unknown>;
const clients: Client[] = [];
afterEach(async () => {
  stopAllTimers();
  await Promise.all(clients.splice(0).map((client) => client.close()));
  await closeAllMcpSessions();
});

export async function evalToken(diet: Diet = "veg", allergens: string[] = [], city = "Bengaluru") {
  const response = await fetch(api + "/eval/token", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ city, diet, allergens }),
  });
  assert.equal(response.status, 200);
  return (await response.json() as { token: string }).token;
}

export async function connect(diet: Diet = "veg", allergens: string[] = [], city = "Bengaluru") {
  const token = await evalToken(diet, allergens, city);
  const transport = new StreamableHTTPClientTransport(new URL("/mcp", api), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  const client = new Client({ name: "twiggy-integration", version: "1.0.0" });
  clients.push(client);
  await client.connect(transport);
  const session = transport.sessionId;
  assert.ok(session);
  // listTools also enables the SDK client's own JSON Schema validation of tool output.
  const { tools } = await client.listTools();

  async function invoke(name: Tool, args: Args) {
    const result = CallToolResultSchema.parse(await client.callTool({ name, arguments: args }));
    assert.equal(result.content.length, 1);
    const block = result.content[0];
    assert.ok(block?.type === "text");
    return { result, text: JSON.parse(block.text) };
  }
  async function call<T extends Tool>(name: T, args: Args = {}): Promise<z.output<(typeof outputs)[T]>> {
    const { result, text } = await invoke(name, args);
    assert.ok(!result.isError, JSON.stringify(text));
    assert.deepEqual(result.structuredContent, text);
    return outputs[name].parse(text) as z.output<(typeof outputs)[T]>;
  }
  async function fails(name: Tool, args: Args, code: string) {
    const { result, text } = await invoke(name, args);
    assert.equal(result.isError, true);
    assert.equal(result.structuredContent, undefined);
    assert.equal(text.error.code, code);
    assert.ok(text.error.message);
    return text.error;
  }
  return { token, session, tools, transport, call, fails };
}

