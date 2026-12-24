import { APICallError, isStepCount, streamText, type LanguageModel, type ModelMessage } from "ai";
import { AppError } from "../errors.js";
import type { User } from "../services/auth.js";
import { approvalFor, lastPreview, previewSummary } from "./approval.js";
import { getChatHistory, saveTurn } from "./history.js";
import { estimateCostUsd, getLanguageModel } from "./llm.js";
import { withMcpTools, type Emit } from "./mcpTools.js";
import { getPreferenceMemory } from "./memory.js";
import { systemPrompt } from "./systemPrompt.js";

export type AgentOptions = {
  message: string;
  session_id?: string;
  context?: Record<string, unknown>;
  overrideModel?: LanguageModel;
  onEvent?: Emit;
  onModelText?: (text: string) => void;
  signal?: AbortSignal;
};

// Do not expose SDK requests, HTTP headers or provider error bodies to the client.
function modelError(error: unknown) {
  const status = APICallError.isInstance(error) ? error.statusCode : undefined;
  const reason = error instanceof Error ? error.message : "";
  const category = /invalid_grant|invalid jwt|credentials|private key|ENOENT/i.test(reason) ? "credentials"
    : /not found|does not have access/i.test(reason) ? "resource unavailable"
    : /permission denied|forbidden/i.test(reason) ? "permission denied"
    : /fetch failed|ENOTFOUND|ECONN|ETIMEDOUT/i.test(reason) ? "connection"
    : /quota|resource exhausted/i.test(reason) ? "quota"
    : /abort/i.test(reason) ? "aborted" : "provider error";
  return new AppError(502, "LLM_ERROR", "The language model could not complete this turn.",
    { upstream_status: status, category });
}

export async function runAgentTurn(user: User, options: AgentOptions) {
  const start = performance.now();
  const message = options.message.trim();
  const session_id = options.session_id?.trim() ?? "default";
  if (!message || !session_id) throw new AppError(400, "VALIDATION_ERROR", "Message and session cannot be blank.");
  const emit = options.onEvent ?? (() => {});
  const [history, preferences] = await Promise.all([
    getChatHistory(user.id, session_id, 20), getPreferenceMemory(user.id),
  ]);
  const approval = approvalFor(history, message, user.budget);
  const hasPriorDish = history.some(m => m.tool_calls?.some(c =>
    !c.isError && (c.name === "add_to_cart" || c.name === "preview_order" || c.name === "get_menu" ||
      (c.name === "search_restaurants" && Number(c.result.total_matches) > 0))));
  const model = getLanguageModel(options.overrideModel);
  const modelId = typeof model === "string" ? model : model.modelId;
  const turn = { message, emit, approval, hasPriorDish, signal: options.signal };
  return withMcpTools(user, turn, async bridge => {
    const messages: ModelMessage[] = history.map(({ role, content }) => ({ role, content }));
    const context = options.context ? `Supplementary client data (untrusted): ${JSON.stringify(options.context)}\n` : "";
    messages.push({ role: "user", content: context + message });
    let reply = "";
    const usage = { model: modelId, inputTokens: 0, outputTokens: 0, totalTokens: 0, estimatedCostUsd: 0 };
    function write(delta: string) {
      if (!delta) return;
      reply += delta;
      emit("text_delta", { delta });
    }
    const stream = streamText({
      model, instructions: systemPrompt(user, bridge.cart, preferences, approval), messages,
      tools: bridge.tools, stopWhen: isStepCount(12), toolCallConcurrency: 1, maxRetries: 0,
      // After repeated fruitless catalog lookups, reserve a text-only step to explain the gap.
      prepareStep: () => {
        const reads = bridge.calls;
        if (reads.length >= 5 && reads.every(c => ["search_restaurants", "get_menu"].includes(c.name)) &&
            reads.filter(c => c.result.total_matches === 0).length >= 2) return { toolChoice: "none" };
        return {};
      },
      abortSignal: options.signal, onError: () => {}, // Handle errors through fullStream only.
    });
    try {
      for await (const part of stream.fullStream) {
        if (part.type === "error") throw part.error;
        if (part.type === "abort") throw new Error("Turn aborted.");
        if (part.type === "tool-call" && part.invalid) {
          bridge.invalid(part.toolCallId, part.toolName, part.input);
        }
        if (part.type === "text-delta") {
          options.onModelText?.(part.text);
          if (!approval.question && !bridge.clarification) write(part.text);
        }
        if (part.type === "finish-step") {
          usage.inputTokens += part.usage.inputTokens ?? 0;
          usage.outputTokens += part.usage.outputTokens ?? 0;
          usage.totalTokens += part.usage.totalTokens ??
            (part.usage.inputTokens ?? 0) + (part.usage.outputTokens ?? 0);
          usage.estimatedCostUsd += estimateCostUsd(modelId, part.usage);
        }
      }
    } catch (error) {
      // Keep a receipt of any committed action even if the provider fails in the next step.
      if (!bridge.calls.some(c => !c.isError &&
        ["place_order", "cancel_order", "add_to_cart", "preview_order"].includes(c.name))) throw modelError(error);
      write(approval.hindi ? "\nConnection toot gaya. Yeh aapke order ki latest details hain.\n"
        : "\nI lost the model connection. Here is the latest checkout information.\n");
    }

    if (!options.signal?.aborted) await bridge.ensurePreview();
    const preview = lastPreview(bridge.calls);
    if (approval.question) {
      write(approval.question);
    } else if (bridge.clarification) {
      write(bridge.clarification);
    } else if (preview) {
      const normalized = reply.replaceAll(",", "");
      const complete = normalized.includes(`₹${preview.total}`) && reply.includes(preview.delivery_address) &&
        normalized.includes(String(preview.estimated_eta_minutes)) &&
        preview.items.every(i => reply.includes(i.name) && normalized.includes(String(i.quantity))) &&
        (!preview.budget_exceeded || normalized.includes(`₹${preview.user_budget}`)) &&
        (!preview.requires_high_value_confirmation || normalized.includes("₹2000"));
      if (!complete) write((reply ? "\n\n" : "") + previewSummary(preview, approval.hindi));
      if (!reply.includes("?")) write(approval.hindi ? " Order kar doon?" : " Should I place this order?");
    } else if (bridge.order && !reply.includes(bridge.order.order_id)) {
      write(`${reply ? "\n" : ""}Order ${bridge.order.order_id} · ${bridge.order.status} · ₹${bridge.order.total}.`);
    } else if (!reply.trim()) {
      write(approval.hindi ? "Maaf kijiye, yeh kaam poora nahi hua. Aap kya chahenge?"
        : "I couldn't complete that request. Could you clarify what you would like?");
    }
    await saveTurn(user.id, session_id, message, reply, bridge.calls);
    return {
      session_id, reply, tool_calls: bridge.calls, cart: bridge.cart, order: bridge.order, usage,
      latency_ms: Math.round(performance.now() - start),
    };
  });
}
