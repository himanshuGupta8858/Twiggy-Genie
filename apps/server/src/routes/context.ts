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
type Weather = typeof offline | { condition: string; temperature_c: number; source: "open-meteo" | "met.no" };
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
  const response = await fetch(url, { signal: AbortSignal.timeout(4500) });
  if (!response.ok) throw new Error("Weather unavailable");
  const { current } = weatherData.parse(await response.json());
  return { condition: condition(current.weather_code), temperature_c: current.temperature_2m, source: "open-meteo" };
}

// Use the nearest hourly forecast for the city center. Never send a user address or GPS.
const forecast = z.object({ properties: z.object({ timeseries: z.array(z.object({
  time: z.iso.datetime(),
  data: z.object({
    instant: z.object({ details: z.object({ air_temperature: z.number() }) }),
    next_1_hours: z.object({ summary: z.object({ symbol_code: z.string() }) }).optional(),
  }),
})).min(1) }) });

async function backupWeather(city: City, entry: { until: number }): Promise<Weather> {
  const { lat, lng } = CITY_DEFAULTS[city];
  const url = `https://api.met.no/weatherapi/locationforecast/2.0/compact?lat=${lat.toFixed(4)}&lon=${lng.toFixed(4)}`;
  const response = await fetch(url, {
    headers: { "User-Agent": "TwiggyGenie/1.0 https://github.com/himanshuGupta8858/Twiggy-Genie" },
    signal: AbortSignal.timeout(5500),
  });
  const expires = Date.parse(response.headers.get("expires") ?? "");
  if (Number.isFinite(expires)) entry.until = Math.max(entry.until, expires);
  if (!response.ok) return offline;
  const { timeseries } = forecast.parse(await response.json()).properties;
  const now = Date.now();
  const hour = timeseries.find(s => s.data.next_1_hours && Date.parse(s.time) <= now && Date.parse(s.time) > now - 3_600_000);
  if (!hour) return offline;
  const symbol = hour.data.next_1_hours!.summary.symbol_code;
  const condition = symbol.includes("thunder") ? "Thunderstorms" : /snow|sleet/.test(symbol) ? "Snow"
    : symbol.includes("rain") ? "Rain" : symbol.includes("fog") ? "Fog"
    : /clearsky|fair/.test(symbol) ? "Clear" : "Cloudy";
  return { condition, temperature_c: hour.data.instant.details.air_temperature, source: "met.no" };
}

export async function weatherFor(city: City): Promise<Weather> {
  if (process.env.DISABLE_EXTERNAL_WEATHER === "true") return offline;
  const now = Date.now();
  const cached = cache.get(city);
  if (cached && cached.until > now) return cached.pending;
  // Share concurrent requests, including the first one after expiry. Never cache user data.
  const entry = { until: now + 60_000, pending: Promise.resolve<Weather>(offline) };
  entry.pending = currentWeather(city).catch(() => backupWeather(city, entry)).catch(() => offline)
    .then(weather => {
      if (weather.source !== "fallback") entry.until = Math.max(entry.until, Date.now() + 15 * 60_000);
      return weather;
    });
  cache.set(city, entry);
  return entry.pending;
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
