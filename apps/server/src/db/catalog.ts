import { readFile } from "node:fs/promises";
import { DishSchema, RestaurantSchema } from "@twiggy/shared";
import { z } from "zod";

const data = new URL("../../../../data/", import.meta.url);

function checkIds(rows: { id: string }[], prefix: string, width: number): Set<string> {
  const ids = new Set(rows.map((row) => row.id));
  for (let i = 1; i <= rows.length; i++) {
    const expected = prefix + String(i).padStart(width, "0");
    if (!ids.has(expected)) throw new Error(`Missing catalog ID ${expected}`);
  }
  return ids;
}

export async function loadCatalog() {
  const [restaurantFile, dishFile] = await Promise.all([
    readFile(new URL("restaurants.json", data), "utf8"),
    readFile(new URL("dishes.json", data), "utf8"),
  ]);
  const restaurants = z.array(RestaurantSchema).length(120).parse(JSON.parse(restaurantFile));
  const dishes = z.array(DishSchema).length(3000).parse(JSON.parse(dishFile));

  const restaurantIds = checkIds(restaurants, "R", 3);
  checkIds(dishes, "D", 4);
  for (const dish of dishes) {
    if (!restaurantIds.has(dish.restaurant_id)) {
      throw new Error(`Unknown restaurant ${dish.restaurant_id} for ${dish.id}`);
    }
  }
  return { restaurants, dishes };
}
