import { createHash } from "node:crypto";
import { normalizeAllergen, type Allergen, type Diet, type Dish, type Restaurant } from "@twiggy/shared";
import { AppError } from "../errors.js";

export const HIGH_VALUE_THRESHOLD = 2000;
type DietInfo = Pick<Dish, "veg_type" | "jain_friendly">;
type Violation = {
  code: "DIET_VIOLATION" | "ALLERGEN_VIOLATION";
  message: string;
  allergen?: Allergen;
};

export function isDishAllowedForDiet(dish: DietInfo, diet: Diet): boolean {
  switch (diet) {
    case "jain": return dish.veg_type === "veg" && dish.jain_friendly === true;
    case "veg": return dish.veg_type === "veg";
    case "eggetarian": return dish.veg_type === "veg" || dish.veg_type === "egg";
    case "nonveg": return true;
    default: return false;
  }
}

export function getDishSafetyViolations(
  dish: DietInfo & Pick<Dish, "allergens">,
  user: { diet: Diet; allergens: readonly string[] },
): Violation[] {
  const violations: Violation[] = [];
  if (!isDishAllowedForDiet(dish, user.diet)) {
    violations.push({ code: "DIET_VIOLATION", message: `This dish conflicts with your ${user.diet} diet.` });
  }
  const blocked = new Set(user.allergens.map(normalizeAllergen));
  for (const allergen of dish.allergens) {
    if (blocked.has(normalizeAllergen(allergen))) {
      violations.push({ code: "ALLERGEN_VIOLATION", allergen, message: `This dish contains ${allergen}.` });
    }
  }
  return violations;
}

export function assertRestaurantOpen(restaurant: Pick<Restaurant, "is_open">): void {
  if (!restaurant.is_open) throw new AppError(400, "RESTAURANT_CLOSED", "The restaurant is closed.");
}

export function computeCartHash(
  restaurantId: string,
  items: readonly { dish_id: string; quantity: number }[],
  deliveryAddress: string,
): string {
  const lines = items.map(({ dish_id, quantity }) => `${dish_id}:${quantity}`).sort();
  return createHash("sha256").update(JSON.stringify([restaurantId, lines, deliveryAddress.trim()])).digest("hex");
}
