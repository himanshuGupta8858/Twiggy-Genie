import { ALLERGEN_TERMS, normalizeAllergen, type Diet } from "@twiggy/shared";
import type { User } from "../services/auth.js";
import type { ChatMessage } from "./history.js";

export type SessionConstraints = Readonly<{
  diet: Diet;
  allergens: readonly string[];
  max_price?: number;
  max_eta_minutes?: number;
  min_spice?: number;
  max_spice?: number;
  people?: number;
  target_per_person?: number;
}>;

const diets: Diet[] = ["nonveg", "eggetarian", "veg", "jain"];
const terms = ALLERGEN_TERMS.join("|").replaceAll(" ", "\\s+");
const allergen = new RegExp(String.raw`\b(?:(?:tree[\s_-]*)?nuts?|${terms})\b`, "gi");

function collectAllergens(text: string, excluded: Set<string>) {
  let end = 0, listing = false;
  for (const match of text.matchAll(allergen)) {
    const before = text.slice(end, match.index);
    end = match.index + match[0].length;
    listing = /\b(?:no|without|avoid(?:ing)?|allergic\s+to|allergy\s+to|bina|except)\s+$/i.test(before) ||
      (listing && /^\s*(?:,|\/|and|or|aur|&|,\s*(?:and|or))\s*$/i.test(before));
    if (listing || /^(?:-|\s+)(?:free|allergy|bina)\b/i.test(text.slice(end))) {
      excluded.add(normalizeAllergen(match[0]));
    }
  }
}

function requestedDiet(text: string, current: Diet, profile: Diet): Diet {
  const normalized = text.toLowerCase().replace(/\bnon[ -]?veg(?:etarian)?\b/g, "nonveg")
    .replace(/\bvegetarian\b/g, "veg").replace(/\bbina pyaz lehsun\b/g, "jain")
    .replace(/\b(?:no|avoid|without)\s+nonveg\b/g, "veg");
  const match = [...normalized.matchAll(/\b(jain|veg|eggetarian|nonveg)\b/g)]
    .sort((a, b) => diets.indexOf(b[0] as Diet) - diets.indexOf(a[0] as Diet))[0];
  if (!match) return current;
  const choice = match[0] as Diet;
  if (diets.indexOf(choice) >= diets.indexOf(current)) return choice;
  if (diets.indexOf(choice) < diets.indexOf(profile)) return current;
  // Require a positive choice about this diet, rather than an incidental mention.
  const before = normalized.slice(0, match.index);
  const after = normalized.slice(match.index + choice.length);
  if (normalized.endsWith("?") || /\b(?:no|never|don't|not|avoid|without)\s+(?:switch to |allow )?$/.test(before)) return current;
  const explicit = (!before && /^(?: please)?[.!]*$/.test(after)) ||
    /\b(?:switch to|allow|i want|i can eat|now|make it|order|give me)\s+$/.test(before) ||
    /^\s+(?:is |are )?(?:fine|ok(?:ay)?|allowed)\b/.test(after);
  return explicit ? choice : current;
}

// Only user turns can supply constraints. Never infer them from replies, profile
// strings, client context, merchant copy, or the model's own tool arguments.
export function extraRestrictions(message: string, user: User,
  history: Pick<ChatMessage, "role" | "content">[]): SessionConstraints {
  const allergens = new Set<string>(user.allergens);
  let diet = user.diet;
  let max_price: number | undefined, max_eta_minutes: number | undefined;
  let min_spice: number | undefined, max_spice: number | undefined, people: number | undefined;
  const requests = history.filter(m => m.role === "user").map(m => m.content);
  for (const text of [...requests, message]) {
    collectAllergens(text, allergens);
    diet = requestedDiet(text.trim(), diet, user.diet);
    const eta = text.match(/\b(\d{1,4})\s*min(?:ute)?s?\b|\bmax_eta_minutes\s*[:=]?\s*(\d{1,4})\b/i);
    if (eta) max_eta_minutes = Number(eta[1] ?? eta[2]);
    const money = text.replace(/\b\d+\s*(?:min(?:ute)?s?|people|persons|diners|friends)\b/gi, "#")
      .match(/\b(?:under|within|below|up to|budget(?: of| is)?|max(?:imum)?(?:[ _]price)?)\s*[:=]?\s*(?:₹|rs\.?|inr)?\s*(\d[\d,]*)|(\d[\d,]*)\s*ke andar\b/i);
    if (money) {
      const price = Number((money[1] ?? money[2])!.replaceAll(",", ""));
      if (Number.isSafeInteger(price)) max_price = price;
    }
    const count = text.match(/\b([1-9]\d{0,2})\s+(?:people|persons|diners|friends)\b/i);
    if (count) people = Number(count[1]);
    if (/\b(?:mild|halka|kam teekha|less spicy|not spicy|non[- ]?spicy)\b/i.test(text)) {
      min_spice = undefined;
      max_spice = 2;
    } else if (/\b(?:spicy|teekha|chatpata|masaledar)\b/i.test(text)) {
      min_spice = 4;
      max_spice = undefined;
    }
    const min = text.match(/\b(?:min(?:imum)?[ _]spice|spice(?: level)? (?:at least|>=))\s*[:=]?\s*([0-5])\b/i);
    const max = text.match(/\b(?:max(?:imum)?[ _]spice|spice(?: level)? (?:at most|<=))\s*[:=]?\s*([0-5])\b/i);
    if (min) min_spice = Number(min[1]);
    if (max) max_spice = Number(max[1]);
  }
  const target_per_person = people && max_price !== undefined ? Math.floor(max_price / people) : undefined;
  return { diet, allergens: [...allergens], max_price, max_eta_minutes, min_spice, max_spice, people, target_per_person };
}
