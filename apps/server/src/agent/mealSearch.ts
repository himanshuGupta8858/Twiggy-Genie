import type { z } from "zod";
import type { searchInput } from "../mcp/schemas.js";
import type { SessionConstraints } from "./constraints.js";

type Search = z.input<typeof searchInput>;

// Predict only a read. Gemini still decides whether the user wants an edit and
// selects the dish and quantity. Compound requests keep the normal tool loop.
export function firstMealSearch(message: string, limits: SessionConstraints): Search | undefined {
  const text = message.toLowerCase().replace(/\s+/g, " ").trim().replace(/[.!]+$/, "");
  if (text.length > 180 || limits.people || /[?;&+\n]/.test(message) ||
      /\b(?:and|or|aur|also|then|plus|with|from|instead|swap|remove|replace|cancel|change|cart|address|deliver to|sent to|send to|usual|again|yesterday|repeat|except|options?|show|list|compare|menu|don't|not|never|mat|ruko)\b/.test(text)) return;

  const { diet, max_price, min_spice, max_spice, max_eta_minutes } = limits;
  const filters: Search = { diet, limit: 4 };
  if (max_price !== undefined) filters.max_price = max_price;
  if (min_spice !== undefined) filters.min_spice = min_spice;
  if (max_spice !== undefined) filters.max_spice = max_spice;
  if (max_eta_minutes !== undefined) filters.max_eta_minutes = max_eta_minutes;

  const subject = text
    .replace(/^(?:please )?(?:order|get me|i want|i'd like|bring me|send me|find me|give me) /, "")
    .replace(/^(?:a|an|some) /, "");
  // Remove only recognised modifiers for the lookup. The full request and
  // every session exclusion still reach the model and the MCP guard.
  const meal = subject
    .replace(/\b(?:under|within|below|up to|in) (?:₹|rs\.? ?|inr )?\d[\d,]*(?: min(?:ute)?s?)?|\b\d+ ke andar/g, "")
    .replace(/\b(?:that arrives|i am|i'm|please|bhai|bhej|chahiye|kuch|something|light|mild|halka|kam teekha|spicy|teekha|chatpata|masaledar|veg|vegetarian|jain|eggetarian|non[ -]?veg)\b/g, "")
    .replace(/\b(?:allergic to|without|no|avoid|bina) [a-z]+|\b[a-z]+[ -]free\b/g, "")
    .replace(/[, ]+/g, " ").trim();
  if (/^(?:desserts?|sweets?|meetha|mithai)$/.test(meal)) return { ...filters, cuisine: "Desserts" };
  const cuisine = /^([a-z]+(?: [a-z]+)?) (?:food|cuisine)$/.exec(meal)?.[1];
  if (cuisine) return { ...filters, query: cuisine };
  if (/^(?:food|meal|lunch|dinner|snack|breakfast)?$/.test(meal)) {
    if (max_price !== undefined || min_spice !== undefined || max_spice !== undefined ||
        max_eta_minutes !== undefined || /\b(?:veg|vegetarian|jain|eggetarian|nonveg)\b/.test(text)) return filters;
    return;
  }

  // Keep ingredient words intact in named dishes (e.g. "veg dum biryani").
  const phrase = subject.replace(/ please$/, "")
    .replace(/^(?:\d+|one|two|three|four) (?:portions? of )?/, "")
    .replace(/ for (?:\d+|one|two|three|four|(?:my|the) (?:team|family|office|group))$/, "")
    .replace(/([a-z]{3,}i)s$/, "$1");
  if (subject !== text || phrase !== subject) {
    if (/^[a-z]+(?: [a-z]+){1,4}$/.test(phrase) &&
        !/\b(?:no|without|not|do|avoid|allergic|for|to|me|only|these|those|the|please)\b/.test(phrase)) {
      return { ...filters, query: phrase };
    }
  }
  return;
}

const quantities: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, do: 2, ek: 1 };

// The entire turn must be an unqualified edit. Never infer a new order or
// silently drop an additional instruction, address change or exclusion.
export function explicitQuantity(text: string) {
  const m = /^(?:(?:actually |please )?(?:make it|keep only|set quantity to) ([1-9]\d?|one|two|three|four|five)|([1-9]\d?|ek|do) kar do)(?: please)?[.!]*$/i.exec(text.trim());
  if (!m) return;
  const value = (m[1] ?? m[2]!).toLowerCase();
  return quantities[value] ?? Number(value);
}
