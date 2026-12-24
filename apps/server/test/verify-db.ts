import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, test } from "node:test";
import { pool } from "../src/db/connection.js";

after(() => pool.end());

// Compare against the raw files independently of the seed parser, including
// whitespace in descriptions and the order of allergens in each JSON array.
for (const table of ["restaurants", "dishes"] as const) {
  test(`stored ${table} match every field in ${table}.json`, async () => {
    const file = new URL(`../../../data/${table}.json`, import.meta.url);
    const expected: { id: string }[] = JSON.parse(await readFile(file, "utf8"));
    const query = table === "restaurants"
      ? "SELECT * FROM restaurants ORDER BY id"
      : "SELECT * FROM dishes ORDER BY id";
    const { rows } = await pool.query(query);
    assert.equal(rows.length, expected.length);
    for (const [i, row] of expected.entries()) {
      assert.deepEqual(rows[i], row, `Row mismatch at ${row.id}`);
    }
  });
}
