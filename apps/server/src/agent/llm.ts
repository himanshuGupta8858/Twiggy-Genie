import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createVertex, type GoogleVertexProviderSettings } from "@ai-sdk/google-vertex";
import type { LanguageModel, LanguageModelUsage } from "ai";
import { AppError } from "../errors.js";

const root = fileURLToPath(new URL("../../../../", import.meta.url));

function vertexAuth(): GoogleVertexProviderSettings["googleAuthOptions"] {
  const raw = process.env.GOOGLE_VERTEX_CREDENTIALS_JSON?.trim();
  if (raw) {
    try {
      const credentials = JSON.parse(raw);
      if (!credentials?.client_email || typeof credentials.private_key !== "string") throw new Error();
      credentials.private_key = credentials.private_key.replace(/\\n/g, "\n");
      return { credentials };
    } catch {
      throw new AppError(503, "VERTEX_CONFIGURATION", "Invalid Vertex service account configuration.");
    }
  }

  const file = process.env.GOOGLE_APPLICATION_CREDENTIALS?.trim();
  if (file && existsSync(resolve(root, file))) {
    process.env.GOOGLE_APPLICATION_CREDENTIALS = resolve(root, file);
  }
  // Use Application Default Credentials, including attached service accounts on Google Cloud.
  return undefined;
}

export const primaryLocation = () => process.env.GOOGLE_VERTEX_LOCATION?.trim() || "us";
export const fallbackLocation = () => process.env.GOOGLE_VERTEX_FALLBACK_LOCATION?.trim() || "global";

// Each endpoint keeps its own client and access-token cache.
const providers = new Map<string, ReturnType<typeof createVertex>>();
function vertexModel(location: string, id: string) {
  if ((process.env.LLM_PROVIDER || "vertex") !== "vertex") {
    throw new AppError(503, "LLM_PROVIDER", "Genie requires the Vertex provider.");
  }
  let provider = providers.get(location);
  if (!provider) {
    provider = createVertex({
      project: process.env.GOOGLE_VERTEX_PROJECT || "voicejanseva",
      location, googleAuthOptions: vertexAuth(),
    });
    providers.set(location, provider);
  }
  return provider(id);
}

export function getLanguageModel(overrideModel?: LanguageModel): LanguageModel {
  return overrideModel ?? vertexModel(primaryLocation(), process.env.LLM_MODEL || "gemini-3.5-flash");
}

export function getFallbackLanguageModel(primaryModelId: string, overrideFallback?: LanguageModel): LanguageModel | undefined {
  const location = fallbackLocation();
  if (location === primaryLocation()) return undefined;
  return overrideFallback ?? vertexModel(location, primaryModelId);
}

// Approximate standard text rates per million tokens, excluding cache discounts.
// https://cloud.google.com/model-garden/pricing
export function estimateCostUsd(model: string, usage: Partial<LanguageModelUsage>, location = primaryLocation()): number {
  const input = usage.inputTokens ?? 0;
  const output = usage.outputTokens ?? 0;
  if (model.endsWith("gemini-3.5-flash")) {
    const global = location === "global";
    return (input * (global ? 1.50 : 1.65) + output * (global ? 9 : 9.90)) / 1e6;
  }
  if (model.includes("gemini-2.5-flash-lite")) return (input * 0.10 + output * 0.40) / 1e6;
  if (model.includes("gemini-2.5-flash")) return (input * 0.30 + output * 2.50) / 1e6;
  if (!model.includes("gemini-2.5-pro")) return 0;
  return input > 200_000 ? (input * 2.50 + output * 15) / 1e6 : (input * 1.25 + output * 10) / 1e6;
}
