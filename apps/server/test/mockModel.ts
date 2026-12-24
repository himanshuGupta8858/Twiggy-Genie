import assert from "node:assert/strict";
import { simulateReadableStream } from "ai";
import { MockLanguageModelV4 } from "ai/test";

type Chunk = Awaited<ReturnType<MockLanguageModelV4["doStream"]>>["stream"] extends ReadableStream<infer C> ? C : never;
export type Step = string | [string, Record<string, unknown>];

export function mock(...script: Step[]) {
  let index = 0;
  return new MockLanguageModelV4({
    doStream: async () => {
      const next = script[index++];
      assert.notEqual(next, undefined, "Unexpected extra model step");
      const chunks: Chunk[] = [{ type: "stream-start", warnings: [] }];
      if (typeof next === "string") {
        chunks.push({ type: "text-start", id: "text" },
          { type: "text-delta", id: "text", delta: next },
          { type: "text-end", id: "text" });
      } else {
        chunks.push({ type: "tool-call", toolName: next![0], toolCallId: `call-${index}`,
          input: JSON.stringify(next![1]) });
      }
      chunks.push({
        type: "finish", finishReason: { unified: typeof next === "string" ? "stop" : "tool-calls", raw: undefined },
        usage: { inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
          outputTokens: { total: 3, text: 3, reasoning: 0 } },
      });
      return { stream: simulateReadableStream({ chunks, initialDelayInMs: null, chunkDelayInMs: null }) };
    },
  });
}
