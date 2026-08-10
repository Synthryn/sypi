import type { Model, ModelThinkingLevel } from "@synthryn/sypi-ai";
import { describe, expect, it } from "vitest";
import { clampDefaultThinkingLevel } from "../src/core/default-thinking-level.ts";

function model(
  options: {
    reasoning?: boolean;
    thinkingLevelMap?: Partial<Record<ModelThinkingLevel, ModelThinkingLevel | null>>;
  } = {},
): Model<"openai-completions"> {
  return {
    id: "thinking-test",
    name: "Thinking Test",
    api: "openai-completions",
    provider: "test",
    baseUrl: "https://example.test/v1",
    reasoning: options.reasoning ?? true,
    ...(options.thinkingLevelMap === undefined
      ? {}
      : { thinkingLevelMap: options.thinkingLevelMap }),
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 128_000,
    maxTokens: 4096,
  };
}

describe("clampDefaultThinkingLevel", () => {
  it("preserves a supported default", () => {
    expect(clampDefaultThinkingLevel(model(), "medium")).toBe("medium");
  });

  it("clamps down without escalating to a stronger supported level", () => {
    expect(clampDefaultThinkingLevel(model(), "max")).toBe("high");
    expect(
      clampDefaultThinkingLevel(
        model({ thinkingLevelMap: { off: null, minimal: null, low: null, medium: null } }),
        "medium",
      ),
    ).toBe("off");
  });

  it("keeps non-reasoning models off", () => {
    expect(clampDefaultThinkingLevel(model({ reasoning: false }), "max")).toBe("off");
    expect(clampDefaultThinkingLevel(model({ reasoning: false }), "off")).toBe("off");
  });

  it("skips levels explicitly disabled by the model map", () => {
    expect(clampDefaultThinkingLevel(model({ thinkingLevelMap: { low: null } }), "low")).toBe(
      "minimal",
    );
    expect(
      clampDefaultThinkingLevel(
        model({ thinkingLevelMap: { off: null, minimal: null, low: null } }),
        "low",
      ),
    ).toBe("off");
  });
});
