import { expect, it } from "vitest";
import type { ControlObject } from "../../../../../packages/protocol/src/session-contract.ts";
import { guardRound } from "../../../../../packages/runtime/src/agent/loop-guard.ts";
import { requestGenerateContent } from "../../../../../packages/runtime/src/providers/_dialects/generate-content.ts";
import { requestResponses } from "../../../../../packages/runtime/src/providers/_dialects/responses.ts";

type Admitted = Parameters<typeof guardRound>[0];

const selection = { accountId: "account-1", apiKey: "synthetic-key-1", model: "synthetic-model-1" };
const LOOPING = "Hmm, I should check the file once more. ";
const varied = (step: number) => `Thought ${step}, ${"unique".repeat(step)} idea ${step * step}. `;

/** Each turn gets its own admission, so cuts in one test never reach another. */
function guard() {
  return guardRound({ admission: {} } as unknown as Admitted, "request-1", undefined, undefined);
}

function sseResponse(frames: readonly string[]): Response {
  return new Response(new TextEncoder().encode(frames.join("")), {
    headers: { "content-type": "text/event-stream; charset=utf-8" },
  });
}

const event = (value: ControlObject) =>
  `event: ${value["type"] as string}\r\ndata: ${JSON.stringify(value)}\r\n\r\n`;

function responsesFrames(reasoningAt: (step: number) => string): string[] {
  return Array.from({ length: 60 }, (_, step) =>
    event({
      type: "response.reasoning_summary_text.delta",
      response_id: "resp-1",
      item_id: "rs-1",
      output_index: 0,
      summary_index: 0,
      delta: reasoningAt(step),
    }),
  );
}

function geminiFrames(reasoningAt: (step: number) => string): string[] {
  return Array.from(
    { length: 60 },
    (_, step) =>
      `event: candidate\r\nid: c${step}\r\ndata: ${JSON.stringify({
        candidates: [
          {
            index: 0,
            content: {
              role: "model",
              parts: [
                { text: reasoningAt(step), thought: true },
                { text: `Reply ${step} ${"new".repeat(step)}. ` },
              ],
            },
          },
        ],
      })}\r\n\r\n`,
  );
}

async function runResponses(reasoningAt: (step: number) => string) {
  const g = guard();
  const seen: string[] = [];
  await requestResponses(
    {
      selection,
      body: { input: [{ role: "user", content: [{ type: "input_text", text: "hi" }] }] },
      onReasoning: (text) => {
        seen.push(text);
        g.onReasoning?.(text);
      },
    },
    async () => sseResponse(responsesFrames(reasoningAt)),
  );
  return { g, seen };
}

async function runGemini(reasoningAt: (step: number) => string) {
  const g = guard();
  const seen: string[] = [];
  await requestGenerateContent(
    {
      selection: { ...selection, model: "gemini-3.8-flash" },
      body: {
        contents: [{ role: "user", parts: [{ text: "hi" }] }],
        generationConfig: { candidateCount: 1 },
      },
      onReasoning: (text) => {
        seen.push(text);
        g.onReasoning?.(text);
      },
    },
    async () => sseResponse(geminiFrames(reasoningAt)),
  );
  return { g, seen };
}

it("Responses: repeating reasoning summary trips the guard, varied summary does not", async () => {
  const looping = await runResponses(() => LOOPING);
  expect(looping.seen[1]).toBe(LOOPING + LOOPING);
  expect(looping.g.tripped()).toBe(true);
  const calm = await runResponses(varied);
  expect(calm.seen).toHaveLength(60);
  expect(calm.g.tripped()).toBe(false);
});

it("Gemini: repeating thought parts trip the guard while the reply varies, varied thoughts do not", async () => {
  const looping = await runGemini(() => LOOPING);
  expect(looping.seen[1]).toBe(LOOPING + LOOPING);
  expect(looping.g.tripped()).toBe(true);
  const calm = await runGemini(varied);
  expect(calm.seen).toHaveLength(60);
  expect(calm.g.tripped()).toBe(false);
});
