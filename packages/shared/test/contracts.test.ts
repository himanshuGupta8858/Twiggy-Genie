import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ALLERGEN_VALUES, CITY_DEFAULTS, CITY_VALUES, calculateEtaMinutes,
  haversineDistanceKm, normalizeAllergen,
} from "../src/index.js";

test("all six cities have deterministic delivery defaults", () => {
  assert.deepEqual(Object.keys(CITY_DEFAULTS), [...CITY_VALUES]);
  for (const city of CITY_VALUES) {
    const { address, lat, lng } = CITY_DEFAULTS[city];
    assert.ok(address.endsWith(city));
    assert.ok(Number.isFinite(lat) && Number.isFinite(lng));
  }
});

test("allergen normalization preserves canonical values and maps common plurals", () => {
  for (const value of ALLERGEN_VALUES) {
    assert.equal(normalizeAllergen(`  ${value.toUpperCase()} `), value);
  }
  assert.equal(normalizeAllergen("Peanuts"), "peanut");
  assert.equal(normalizeAllergen("  Tree   Nuts "), "tree_nut");
  assert.equal(normalizeAllergen("nuts"), "tree_nut");
  assert.equal(normalizeAllergen("EGGS"), "egg");
  assert.equal(normalizeAllergen("  Sesame  "), "sesame");
});

test("Haversine distance accounts for latitude and ETA rounds travel with a five-minute floor", () => {
  assert.equal(haversineDistanceKm(12, 77, 12, 77), 0);
  assert.ok(Math.abs(haversineDistanceKm(60, 0, 60, 1) - 55.597) < 0.01);
  assert.equal(calculateEtaMinutes(12, 12, 77, 12, 77), 17);
  assert.equal(calculateEtaMinutes(12, 0, 0, 0, 0.05), 26);
});
