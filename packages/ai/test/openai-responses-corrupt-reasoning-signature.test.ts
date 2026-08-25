import { describe, expect, it } from "vitest";
import { convertResponsesMessages } from "../src/api/openai-responses-shared.ts";
import { getModel } from "../src/compat.ts";
import type { AssistantMessage, Context, ThinkingContent, Usage } from "../src/types.ts";

const usage: Usage = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

const model = getModel("openai", "gpt-5.5");

function contextWithSignature(thinkingSignature: string): Context {
  const thinking: ThinkingContent = {
    type: "thinking",
    thinking: "private reasoning",
    thinkingSignature,
  };
  const assistant: AssistantMessage = {
    role: "assistant",
    content: [thinking, { type: "text", text: "visible answer" }],
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage,
    stopReason: "stop",
    timestamp: Date.now() - 1000,
  };
  return {
    systemPrompt: "You are concise.",
    messages: [
      { role: "user", content: "hello", timestamp: Date.now() - 2000 },
      assistant,
      { role: "user", content: "again", timestamp: Date.now() },
    ],
  };
}

function convert(context: Context): ReturnType<typeof convertResponsesMessages> {
  return convertResponsesMessages(model, context, new Set(["openai", "openai-codex", "opencode"]));
}

describe("OpenAI Responses corrupt thinking signature", () => {
  it("replays a well-formed reasoning signature", () => {
    const signature = JSON.stringify({ type: "reasoning", id: "rs_1", summary: [] });
    const input = convert(contextWithSignature(signature));

    expect(input.filter((item) => "type" in item && item.type === "reasoning")).toEqual([
      { type: "reasoning", id: "rs_1", summary: [] },
    ]);
  });

  it.each([
    ["non-JSON bytes", "not-json"],
    ["a JSON scalar", "42"],
    ["a JSON null", "null"],
    ["an object of the wrong shape", JSON.stringify({ type: "message", id: "rs_1" })],
    ["a reasoning item without an id", JSON.stringify({ type: "reasoning", summary: [] })],
  ])("drops the reasoning block when the signature is %s", (_label, signature) => {
    const context = contextWithSignature(signature);

    expect(() => convert(context)).not.toThrow();
    const input = convert(context);
    expect(input.filter((item) => "type" in item && item.type === "reasoning")).toEqual([]);
    // The rest of the turn still replays, so one corrupt block does not break the request.
    expect(
      input.some(
        (item) =>
          "type" in item &&
          item.type === "message" &&
          Array.isArray(item.content) &&
          item.content.some(
            (part) => "text" in part && (part as { text: string }).text === "visible answer",
          ),
      ),
    ).toBe(true);
  });
});
