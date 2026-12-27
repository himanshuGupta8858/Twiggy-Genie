import assert from "node:assert/strict";
import { test } from "node:test";
import { explicitQuantity, firstMealSearch } from "../src/agent/mealSearch.js";

const base = { diet: "veg", allergens: ["peanut"] } as const;

test("only whole quantity commands can skip the model", () => {
  for (const phrase of ["make it two, but change the address", "don't make it two", "make it two?",
    "keep only one and add a drink", "do kar do, bina doodh", "set quantity to 0"]) {
    assert.equal(explicitQuantity(phrase), undefined, phrase);
  }
  assert.equal(explicitQuantity("do kar do!"), 2);
  assert.equal(explicitQuantity("Set quantity to 3"), 3);
  assert.equal(explicitQuantity("Actually keep only one"), 1);
});

test("complex requests, browsing and multi-party edits retain the full model loop", () => {
  for (const message of ["Order dosa and tea", "Show veg options", "order a snack from Cafe 3",
    "order it again", "send a meal to a different address", "order idli\nno wait", "order a dosa with coffee",
    "don't order a dosa", "cancel my order", "bhai kuch teekha aur ek coffee"]) {
    assert.equal(firstMealSearch(message, base), undefined, message);
  }
  assert.equal(firstMealSearch("get me lunch", { ...base, people: 3, max_price: 600 }), undefined);
});

test("initial searches keep the user's filters and extract only the dish for literal queries", () => {
  const meal = firstMealSearch("bhai kuch teekha veg bhej 320 ke andar", { ...base, min_spice: 4, max_price: 320 });
  assert.deepEqual(meal, { diet: "veg", min_spice: 4, max_price: 320, limit: 4 });
  assert.equal(firstMealSearch("Order three Medu Vada", base)?.query, "medu vada");
  assert.equal(firstMealSearch("Veg dum biryani for four", base)?.query, "veg dum biryani");
  assert.equal(firstMealSearch("A dessert under 200", { ...base, max_price: 200 })?.cuisine, "Desserts");
  assert.equal(firstMealSearch("Please", base), undefined);
});
