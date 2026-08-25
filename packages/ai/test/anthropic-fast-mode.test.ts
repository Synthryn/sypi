import { describe, expect, it } from "vitest";
import { getModel } from "../src/compat.ts";

describe("Anthropic fast model variants", () => {
  it.each([
    [
      "anthropic",
      "claude-opus-4-8-fast",
      "claude-opus-4-8",
      () => getModel("anthropic", "claude-opus-4-8-fast"),
    ],
    [
      "github-copilot",
      "claude-opus-4.8-fast",
      "claude-opus-4.8",
      () => getModel("github-copilot", "claude-opus-4.8-fast"),
    ],
  ] as const)("defines %s/%s as a fast base-model alias", (provider, id, baseId, loadModel) => {
    const model = loadModel();
    expect(model).toMatchObject({
      requestModelId: baseId,
      speed: "fast",
      headers: { "anthropic-beta": "fast-mode-2026-02-01" },
    });
  });
});
