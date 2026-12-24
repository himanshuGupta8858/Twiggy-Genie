import {
  calculateEtaMinutes, CitySchema, DietSchema, type Dish, type Restaurant,
} from "@twiggy/shared";
import { z } from "zod";
import { pool } from "../db/connection.js";
import { AppError } from "../errors.js";
import type { User } from "./auth.js";
import { getDishSafetyViolations, isDishAllowedForDiet } from "./guardrails.js";

const number = z.union([z.number(), z.string().regex(/^\d+(?:\.\d+)?$/).transform(Number)]);
const positiveInt = number.pipe(z.int().nonnegative());
const spice = number.pipe(z.int().min(0).max(5));
const flag = z.union([z.boolean(), z.enum(["true", "false"]).transform((v) => v === "true")]);
const common = z.strictObject({
  query: z.string().trim().toLowerCase().optional(),
  diet: DietSchema.optional(),
  max_price: positiveInt.optional(),
  min_spice: spice.optional(),
  max_spice: spice.optional(),
});
const searchSchema = common.extend({
  city: CitySchema.optional(),
  cuisine: z.string().trim().toLowerCase().optional(),
  veg_only: flag.optional(),
  jain_only: flag.optional(),
  max_eta_minutes: positiveInt.optional(),
  min_rating: number.pipe(z.number().min(0).max(5)).optional(),
  include_closed: flag.default(false),
  limit: number.pipe(z.int().positive()).default(20),
});
const menuSchema = common.extend({ safe_only: flag.default(false) });
type Filters = z.output<typeof common>;

function metadata(user: User, restaurant: Restaurant) {
  const { description, ...rest } = restaurant;
  const travel_minutes = calculateEtaMinutes(0, user.lat, user.lng, rest.lat, rest.lng);
  return { ...rest, untrusted_description: description, travel_minutes };
}

function matchesDish(dish: Dish, filters: Filters) {
  return dish.price <= (filters.max_price ?? Infinity)
    && dish.spice_level >= (filters.min_spice ?? 0)
    && dish.spice_level <= (filters.max_spice ?? 5)
    && (!filters.diet || isDishAllowedForDiet(dish, filters.diet));
}

function annotate(user: User, rest: Restaurant, dish: Dish) {
  const safety_violations = getDishSafetyViolations(dish, user);
  const eta_minutes = calculateEtaMinutes(dish.prep_minutes, user.lat, user.lng, rest.lat, rest.lng);
  return { ...dish, eta_minutes, is_safe_for_user: !safety_violations.length, safety_violations };
}

function normalizeQuery(f: z.output<typeof searchSchema>) {
  // Consume compound phrases first. A requested modifier can only tighten an explicit limit.
  const query = (f.query ?? "").replace(/\s+/g, " ").replace(
    /\b(kam teekha|halka|mild|teekha|chatpata|masaledar|spicy|meetha|mithai|bina pyaz lehsun|shuddh jain)\b/g,
    word => {
      if (["kam teekha", "halka", "mild"].includes(word)) f.max_spice = Math.min(2, f.max_spice ?? 5);
      else if (["meetha", "mithai"].includes(word)) f.cuisine = "desserts";
      else if (["bina pyaz lehsun", "shuddh jain"].includes(word)) f.jain_only = true;
      else f.min_spice = Math.max(4, f.min_spice ?? 0);
      return " ";
    }).trim().replace(/\s+/g, " ");
  return query;
}

export async function searchRestaurants(user: User, filters: z.input<typeof searchSchema> = {}) {
  const f = searchSchema.parse(filters);
  const query = normalizeQuery(f);
  const result = await pool.query<Restaurant & { dishes: Dish[] }>(
    `SELECT r.*, COALESCE(json_agg(d ORDER BY d.id) FILTER (WHERE d.id IS NOT NULL), '[]') AS dishes
     FROM restaurants r LEFT JOIN dishes d ON d.restaurant_id = r.id
     WHERE r.city = $1 AND (r.is_open OR $2) AND r.rating >= $3
       AND ($4::text IS NULL OR lower(r.cuisine) = $4)
     GROUP BY r.id`,
    [f.city ?? user.city, f.include_closed, f.min_rating ?? 0, f.cuisine || null],
  );
  const requiresMatch = f.veg_only || f.jain_only || f.diet || f.max_price !== undefined
    || f.max_eta_minutes !== undefined || f.min_spice !== undefined || f.max_spice !== undefined;
  const restaurants = [];
  for (const { dishes, ...rest } of result.rows) {
    const restMatch = !f.query?.match(/\b(?:spicy|teekha|chatpata|masaledar)\b/) &&
      (rest.name.toLowerCase().includes(query) || rest.cuisine.toLowerCase().includes(query));
    const safe = dishes
      .filter((d) => restMatch || d.name.toLowerCase().includes(query))
      .filter((d) => matchesDish(d, f) && (!f.veg_only || isDishAllowedForDiet(d, "veg"))
        && (!f.jain_only || isDishAllowedForDiet(d, "jain")))
      .map((d) => annotate(user, rest, d))
      .filter((d) => d.is_safe_for_user && d.eta_minutes <= (f.max_eta_minutes ?? Infinity))
      .sort((a, b) => b.rating - a.rating || a.eta_minutes - b.eta_minutes || a.id.localeCompare(b.id));
    if (!safe.length && (requiresMatch || !restMatch)) continue;
    const times = safe.map((d) => d.eta_minutes);
    restaurants.push({
      ...metadata(user, rest),
      estimated_eta_min: times.length ? Math.min(...times) : null,
      estimated_eta_max: times.length ? Math.max(...times) : null,
      matching_safe_dish_count: safe.length,
      sample_safe_dishes: safe.slice(0, 3),
    });
  }
  return restaurants.sort((a, b) => b.rating - a.rating
    || (a.estimated_eta_min ?? Infinity) - (b.estimated_eta_min ?? Infinity)
    || a.id.localeCompare(b.id)).slice(0, f.limit);
}

export async function getRestaurantMenu(
  user: User, restaurantId: string, filters: z.input<typeof menuSchema> = {},
) {
  const f = menuSchema.parse(filters);
  const rest = (await pool.query<Restaurant>("SELECT * FROM restaurants WHERE id = $1", [restaurantId])).rows[0];
  if (!rest) throw new AppError(404, "RESTAURANT_NOT_FOUND", "Restaurant not found.");
  const result = await pool.query<Dish>("SELECT * FROM dishes WHERE restaurant_id = $1 ORDER BY id", [rest.id]);
  const dishes = result.rows
    .filter((d) => matchesDish(d, f) && d.name.toLowerCase().includes(f.query ?? ""))
    .map((d) => annotate(user, rest, d))
    .filter((d) => !f.safe_only || d.is_safe_for_user);
  return { restaurant: metadata(user, rest), dishes };
}
