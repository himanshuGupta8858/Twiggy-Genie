import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { test } from "node:test";
import { approvalFor } from "../src/agent/approval.js";
import { api } from "./testServer.js";

test("built web routes serve the SPA while API and MCP paths keep JSON errors", async () => {
  const built = existsSync(new URL("../../web/dist/index.html", import.meta.url));
  for (const path of ["/", "/chat/lunch"]) {
    const res = await fetch(new URL(path, api));
    assert.equal(res.status, built ? 200 : 404);
    if (built) {
      assert.match(res.headers.get("content-type")!, /text\/html/);
      assert.match(await res.text(), /id="root"/);
    }
  }
  for (const path of ["/api/unknown", "/api/cart/not-a-route", "/mcp/unknown"]) {
    const res = await fetch(new URL(path, api));
    assert.equal(res.status, 404);
    assert.match(res.headers.get("content-type")!, /application\/json/);
    assert.deepEqual(await res.json(), { error: { code: "NOT_FOUND", message: "Route not found." } });
  }
  for (const path of ["/api/cart", "/mcp"]) assert.equal((await fetch(new URL(path, api))).status, 401);
});

test("checkout accepts explicit UI approvals but rejects conditions, edits and negation", () => {
  for (const phrase of ["Yes, confirm and place the order", "yes, go ahead and place it!", "Yes", "confirm"]) {
    const state = approvalFor([], phrase, 500);
    assert.equal(state.accepted, true, phrase);
    assert.equal(state.canPlace, false, "No approval without an existing preview");
  }
  for (const phrase of ["no", "don't place it", "yes, but wait", "yes, confirm and place the order if it's cheap",
    "yes, go ahead and place it?", "yes, change the address", "yes, make it two"]) {
    assert.equal(approvalFor([], phrase, 500).accepted, false, phrase);
  }
});
