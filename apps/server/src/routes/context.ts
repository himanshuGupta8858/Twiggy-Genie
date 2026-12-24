import { Router } from "express";
import { z } from "zod";
import { CITY_DEFAULTS, CitySchema, type City } from "@twiggy/shared";
import { requireAuth } from "../middleware/auth.js";
import type { User } from "../services/auth.js";

const ist = new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", hour: "numeric", hour12: false });
export function mealTime(now: Date) {
  const ist_hour = Number(ist.format(now)) % 24;
  const time_slot = ist_hour < 5 || ist_hour >= 23 ? "Late Night"
    : ist_hour < 11 ? "Morning Breakfast" : ist_hour < 16 ? "Lunch"
    : ist_hour < 19 ? "Evening Chai & Snacks" : "Dinner";
  return { ist_hour, time_slot } as const;
}

const offline = { condition: "Unavailable", temperature_c: null, source: "fallback" } as const;
type Weather = typeof offline | { condition: string; temperature_c: number; source: "open-meteo" };
const weatherData = z.object({ current: z.object({ temperature_2m: z.number(), weather_code: z.int().min(0).max(99) }) });
const cache = new Map<City, { until: number; pending: Promise<Weather> }>();

function condition(code: number) {
  if (code >= 95) return "Thunderstorms";
  if ((code >= 71 && code <= 77) || code >= 85) return "Snow";
  if (code >= 51) return "Rain";
  if (code >= 45) return "Fog";
  return code <= 1 ? "Clear" : "Cloudy";
}

async function currentWeather(city: City): Promise<Weather> {
  const { lat, lng } = CITY_DEFAULTS[city];
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lng}&current=temperature_2m,weather_code`;
  const response = await fetch(url, { signal: AbortSignal.timeout(1500) });
  if (!response.ok) return offline;
  const { current } = weatherData.parse(await response.json());
  return { condition: condition(current.weather_code), temperature_c: current.temperature_2m, source: "open-meteo" };
}

export async function weatherFor(city: City): Promise<Weather> {
  if (process.env.DISABLE_EXTERNAL_WEATHER === "true") return offline;
  const now = Date.now();
  const cached = cache.get(city);
  if (cached && cached.until > now) return cached.pending;
  // Share concurrent requests, including the first one after expiry. Never cache user data.
  const pending = currentWeather(city).catch(() => offline);
  cache.set(city, { until: now + 15 * 60_000, pending });
  return pending;
}

const meals = {
  "Morning Breakfast": "breakfast", "Lunch": "lunch", "Evening Chai & Snacks": "evening snack",
  "Dinner": "dinner", "Late Night": "late-night bite",
};
const diets = { veg: "vegetarian", jain: "Jain", nonveg: "non-vegetarian", eggetarian: "eggetarian" };
function suggestions(slot: keyof typeof meals, weather: Weather, user?: User) {
  const meal = meals[slot];
  const diet = user ? diets[user.diet] + " " : "";
  const avoid = user?.allergens.length ? ", avoiding " + user.allergens.map(a => a.replace("_", " ")).join(" and ") : "";
  const budget = user?.budget ?? 500;
  const mood = ["Rain", "Thunderstorms"].includes(weather.condition) ? "Rainy-day comfort"
    : weather.temperature_c === null ? "Local favourite" : weather.temperature_c >= 30 ? "Cool & refreshing"
    : weather.temperature_c < 20 ? "Warm & cosy" : "Fresh & light";
  const options = [
    ["Quick " + meal, "a quick", "time"],
    [mood, mood === "Local favourite" ? "a local favourite for my" : "a " + mood.toLowerCase() + " option for my", "weather"],
    [`Under ₹${budget}`, "a top-rated, good-value", "budget"],
  ] as const;
  return options.map(([label, style, tag]) => ({
    label, tag, prompt: `Find me ${style} ${diet}${meal} within ₹${budget}${avoid}.`,
  }));
}

export const contextRoutes = Router();
contextRoutes.get("/context/suggestions", (req, res, next) => {
  if (req.get("authorization") !== undefined) return requireAuth(req, res, next);
  next();
}, async (req, res) => {
  const city = CitySchema.optional().parse(req.query.city) ?? req.user?.city ?? "Bengaluru";
  const weather = await weatherFor(city);
  const time = mealTime(new Date());
  res.set("Cache-Control", "private, no-store");
  res.json({ city, ...time, weather, suggestions: suggestions(time.time_slot, weather, req.user) });
});
