import { z } from "zod";

export const DIET_VALUES = ["veg", "jain", "eggetarian", "nonveg"] as const;
export const VEG_TYPE_VALUES = ["veg", "egg", "nonveg"] as const;
export const ALLERGEN_VALUES = [
  "dairy", "gluten", "soy", "peanut", "tree_nut", "egg", "shellfish",
] as const;
export const ORDER_STATUS_VALUES = [
  "PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED", "CANCELLED",
] as const;
export const CITY_VALUES = [
  "Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Chennai", "Pune",
] as const;
export const CUISINE_VALUES = [
  "South Indian", "Chinese", "Street Food", "Healthy",
  "North Indian", "Seafood", "Biryani", "Desserts",
] as const;

export const DietSchema = z.enum(DIET_VALUES);
export const VegTypeSchema = z.enum(VEG_TYPE_VALUES);
export const AllergenSchema = z.enum(ALLERGEN_VALUES);
export const OrderStatusSchema = z.enum(ORDER_STATUS_VALUES);
export const CitySchema = z.enum(CITY_VALUES);
export const CuisineSchema = z.enum(CUISINE_VALUES);

export type Diet = z.infer<typeof DietSchema>;
export type VegType = z.infer<typeof VegTypeSchema>;
export type Allergen = z.infer<typeof AllergenSchema>;
export type OrderStatus = z.infer<typeof OrderStatusSchema>;
export type City = z.infer<typeof CitySchema>;
export type Cuisine = z.infer<typeof CuisineSchema>;

export const CITY_DEFAULTS = {
  Bengaluru: { address: "MG Road, Bengaluru", lat: 12.9716, lng: 77.5946 },
  Mumbai: { address: "Bandra West, Mumbai", lat: 19.0760, lng: 72.8777 },
  Delhi: { address: "Connaught Place, Delhi", lat: 28.6139, lng: 77.2090 },
  Hyderabad: { address: "Banjara Hills, Hyderabad", lat: 17.3850, lng: 78.4867 },
  Chennai: { address: "T. Nagar, Chennai", lat: 13.0827, lng: 80.2707 },
  Pune: { address: "Koregaon Park, Pune", lat: 18.5204, lng: 73.8567 },
} as const satisfies Record<City, { address: string; lat: number; lng: number }>;

const restaurantId = z.string().regex(/^R\d{3}$/);
const rating = z.number().min(0).max(5);

export const RestaurantSchema = z.strictObject({
  id: restaurantId,
  name: z.string().min(1),
  city: CitySchema,
  cuisine: CuisineSchema,
  description: z.string(), // Untrusted catalog text. Preserve it verbatim.
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  rating,
  open_hours: z.string().min(1),
  is_open: z.boolean(),
  price_band: z.int().min(1).max(4),
});

export const DishSchema = z.strictObject({
  id: z.string().regex(/^D\d{4}$/),
  restaurant_id: restaurantId,
  name: z.string().min(1),
  veg_type: VegTypeSchema,
  jain_friendly: z.boolean(),
  spice_level: z.int().min(0).max(5),
  allergens: z.array(AllergenSchema),
  price: z.int().positive(),
  prep_minutes: z.int().positive(),
  rating,
});

export type Restaurant = z.infer<typeof RestaurantSchema>;
export type Dish = z.infer<typeof DishSchema>;

const aliases: Record<Allergen, string[]> = {
  peanut: ["peanuts", "groundnut", "groundnuts", "moongfali"],
  tree_nut: ["cashew", "cashews", "almond", "almonds", "walnut", "walnuts", "pistachio", "pistachios", "kaju", "badam"],
  shellfish: ["shellfishes", "shrimp", "shrimps", "prawn", "prawns", "crab", "crabs", "lobster", "lobsters"],
  dairy: ["milk", "butter", "ghee", "paneer", "cream", "cheese", "curd", "yogurt", "doodh"],
  gluten: ["wheat", "maida", "atta"],
  soy: ["soya", "tofu", "soy sauce"],
  egg: ["eggs", "anda", "ande"],
};
const canonical = new Map<string, Allergen>();
for (const key of ALLERGEN_VALUES) {
  for (const alias of [key, ...aliases[key]]) canonical.set(alias, key);
}
export const ALLERGEN_TERMS = [...canonical.keys()].sort((a, b) => b.length - a.length);

export function normalizeAllergen(input: string): string {
  const value = input.trim().toLowerCase().replace(/\s+/g, " ");
  if (/^(?:tree[\s_-]*)?nuts?$/.test(value)) return "tree_nut";
  return canonical.get(value) ?? value;
}

const radians = Math.PI / 180;
const earthRadiusKm = 6371;

export function haversineDistanceKm(
  lat1: number, lng1: number, lat2: number, lng2: number,
): number {
  const dLat = (lat2 - lat1) * radians;
  const dLng = (lng2 - lng1) * radians;
  const a = Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * radians) * Math.cos(lat2 * radians) * Math.sin(dLng / 2) ** 2;
  return 2 * earthRadiusKm * Math.asin(Math.min(1, Math.sqrt(a)));
}

export function calculateEtaMinutes(
  prepMinutes: number, userLat: number, userLng: number, restLat: number, restLng: number,
): number {
  const distanceKm = haversineDistanceKm(userLat, userLng, restLat, restLng);
  return prepMinutes + Math.max(5, Math.round(distanceKm * 2.5));
}
