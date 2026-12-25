import type { z } from "zod";
import { previewOutput } from "../mcp/schemas.js";
import type { ChatMessage } from "./history.js";
import type { ToolTraceEntry } from "./mcpTools.js";

type Preview = z.infer<typeof previewOutput>;
const english = /^(?:yes(?: please)?|confirm|i confirm|place (?:it|the order)|go ahead|yes,? (?:place it|(?:confirm|go ahead)(?: and place (?:it|the order))?))[.!]*$/i;
const hinglish = /^(?:haan(?:,? (?:ji|(?:order )?kar do))?|theek hai kar do|order bhej do|हाँ(?: जी| ऑर्डर कर दो)?|हां(?: जी| ऑर्डर कर दो)?)[.!।]*$/i;
function affirmative(text: string) {
  const normalized = text.trim().replace(/\s+/g, " ");
  return english.test(normalized) || hinglish.test(normalized);
}

function usesHinglish(message: string) {
  return hinglish.test(message) || /\b(?:bhai|kuch|teekha|halka|chatpata|masaledar|meetha|mithai|pyaz|shuddh|bhej|kar do|chahiye|haan|andar)\b|[\u0900-\u097F]/i.test(message);
}

export function lastPreview(calls?: ToolTraceEntry[] | null): Preview | undefined {
  const last = calls?.findLast((call) => !call.isError &&
    ["preview_order", "place_order", "add_to_cart"].includes(call.name));
  if (last?.name === "preview_order") return previewOutput.safeParse(last.result).data;
}

export function previewSummary(p: Preview, hindi = false) {
  const items = p.items.map((item) => `${item.quantity} × ${item.name} (₹${item.line_total})`);
  if (hindi) {
    const budget = p.budget_exceeded ? ` Aapke ₹${p.user_budget} budget se zyada hai.` : "";
    const high = p.requires_high_value_confirmation ? " ₹2,000 ki limit bhi paar ho gayi hai." : "";
    return `${p.restaurant_name} — ${items.join(", ")}. Total ₹${p.total}.${budget}${high} Delivery ${p.delivery_address} par ${p.estimated_eta_minutes} minute mein.`;
  }
  const warnings = [
    ...(p.budget_exceeded ? [`above your ₹${p.user_budget} budget`] : []),
    ...(p.requires_high_value_confirmation ? ["above the ₹2,000 threshold"] : []),
  ];
  const warning = warnings.length ? `, ${warnings.join(" and ")}` : "";
  return `${p.restaurant_name} — ${items.join(", ")}. Total ₹${p.total}${warning}. ETA ${p.estimated_eta_minutes} minutes. Delivery to ${p.delivery_address}.`;
}

function secondQuestion(p: Preview, budget: number, hindi: boolean) {
  const current = p.total > budget ? { ...p, user_budget: budget, budget_exceeded: true } : p;
  if (hindi) return `${previewSummary(current, true)} Ek baar aur confirm karein. Order kar doon?`;
  return `${previewSummary(current)} Please confirm again. Should I place this order?`;
}

// Only a successful preview in this session's preceding turn can grant authority.
// The second approval is tied to a server-rendered warning and two distinct user messages.
export function approvalFor(history: ChatMessage[], message: string, budget: number) {
  const previous = history.at(-1);
  const first = lastPreview(history.at(-3)?.tool_calls);
  const lastUser = history.at(-2)?.content ?? "";
  const reconfirming = !!first && previous?.content === secondQuestion(first, budget, usesHinglish(lastUser))
    && affirmative(lastUser);
  const pending = reconfirming ? first : lastPreview(previous?.tool_calls);
  const accepted = affirmative(message);
  const hindi = usesHinglish(message);
  // A bare yes cannot disambiguate a choice between alternatives.
  const unresolvedChoice = accepted && !pending &&
    /\b(?:or|which|alternatives?|options|ya|kaun\s*s[ai]|kis dish|no matches|koi match nahi)\b|(?:^|\n)\s*(?:2[.)]|[-*] )/i.test(previous?.content ?? "");
  const needsSecond = !!pending && (pending.requires_high_value_confirmation ||
    pending.budget_exceeded || pending.total > budget);
  return {
    pending, accepted, needsSecond, hindi, unresolvedChoice,
    canPlace: !!pending && accepted && (!needsSecond || reconfirming),
    question: pending && accepted && needsSecond && !reconfirming ? secondQuestion(pending, budget, hindi) : undefined,
  };
}
export type Approval = ReturnType<typeof approvalFor>;
