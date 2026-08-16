import { describe, expect, it } from "vitest";
import { estimateTokens, tokenizerFamily, worstCaseTokens } from "@synthryn/sypi-ai";
import { MINIMAL_SOLUTION_RULE, TERSE_OUTPUT_RULE } from "../src/core/session-style.ts";
import {
  composeSessionPrompt,
  DEFAULT_SESSION_PROMPT_SWITCHES,
  SESSION_PROMPT_PREFIX_TOKEN_BUDGET,
} from "../src/core/session-prompt.ts";

describe("composeSessionPrompt", () => {
  it("restores missing default style policy to an existing core prompt without duplication", () => {
    const current =
      "host\n\nsypi:\n- Intent: state assumptions when uncertain; surface tradeoffs instead of silently picking.";

    const prompt = composeSessionPrompt(current, "codex-test");

    expect(prompt).toContain(TERSE_OUTPUT_RULE);
    expect(prompt).toContain(MINIMAL_SOLUTION_RULE);
    expect(prompt.split(TERSE_OUTPUT_RULE)).toHaveLength(2);
    expect(prompt.split(MINIMAL_SOLUTION_RULE)).toHaveLength(2);
  });

  it("does not restore a style block a profile explicitly disables", () => {
    const current =
      "host\n\nsypi:\n- Intent: state assumptions when uncertain; surface tradeoffs instead of silently picking.";

    const prompt = composeSessionPrompt(current, "codex-test", {
      guidelines: true,
      docs: false,
      terseOutput: false,
      minimalSolution: true,
    });

    expect(prompt).not.toContain(TERSE_OUTPUT_RULE);
    expect(prompt).toContain(MINIMAL_SOLUTION_RULE);
  });

  it("keeps style choices as a deterministic tail after shared prompt content", () => {
    const paths = { readme: "/pkg/README.md", docs: "/pkg/docs", examples: "/pkg/examples" };
    const withoutStyle = composeSessionPrompt(
      "host",
      "codex-test",
      {
        ...DEFAULT_SESSION_PROMPT_SWITCHES,
        docs: true,
        terseOutput: false,
        minimalSolution: false,
      },
      paths,
    );
    const withStyle = composeSessionPrompt(
      "host",
      "codex-test",
      { ...DEFAULT_SESSION_PROMPT_SWITCHES, docs: true },
      paths,
    );

    expect(withStyle.startsWith(`${withoutStyle}\n\n`)).toBe(true);
    expect(
      composeSessionPrompt(
        "host",
        "codex-test",
        { ...DEFAULT_SESSION_PROMPT_SWITCHES, docs: true },
        paths,
      ),
    ).toBe(withStyle);
  });

  it.each(["claude-fable-5", "gpt-5.6-terra"])(
    "keeps each strict style block small for %s",
    (modelId) => {
      const family = tokenizerFamily(modelId);
      expect(estimateTokens(TERSE_OUTPUT_RULE, family)).toBeLessThanOrEqual(90);
      expect(estimateTokens(MINIMAL_SOLUTION_RULE, family)).toBeLessThanOrEqual(100);
    },
  );

  it.each([
    ["claude-fable-5", 374, 505],
    ["gpt-5.6-terra", 373, 485],
  ])(
    "measures the all-enabled %s sealed prefix within budget",
    (modelId, expectedEstimate, expectedWorstCase) => {
      const prompt = composeSessionPrompt("", modelId, {
        ...DEFAULT_SESSION_PROMPT_SWITCHES,
        docs: true,
      });
      const family = tokenizerFamily(modelId);
      const estimate = estimateTokens(prompt, family);

      const worstCase = worstCaseTokens(estimate, family);

      expect(estimate).toBe(expectedEstimate);
      expect(worstCase).toBe(expectedWorstCase);
      expect(worstCase).toBeLessThanOrEqual(SESSION_PROMPT_PREFIX_TOKEN_BUDGET);
    },
  );
});
