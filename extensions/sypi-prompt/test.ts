import { beforeEach, describe, expect, it } from "vitest";
import {
  composeSystemPrompt,
  DEFAULT_SWITCHES,
  PROMPT_PREFIX_TOKEN_BUDGET,
} from "../../core/prompt.ts";
import { MINIMAL_SOLUTION_RULE, TERSE_OUTPUT_RULE } from "../../core/style.ts";
import { estimateTokens, tokenizerFamily, worstCaseTokens } from "../../core/tokens.ts";
import { writeProfile } from "../../core/profile.ts";
import { createHarness, type Harness } from "../../test/harness.ts";
import extension from "./index.ts";

const PREFIX_MEASUREMENTS = [
  { modelId: "claude-fable-5", family: "claude", estimate: 706, worstCase: 954 },
  { modelId: "gpt-5.6-terra", family: "o200k", estimate: 693, worstCase: 901 },
] as const;

describe("sypi-prompt", () => {
  let h: Harness;

  const compose = async (): Promise<string> => {
    const [result] = (await h.emit("before_agent_start", {
      type: "before_agent_start",
      prompt: "hi",
      systemPrompt: "HOST BASE",
    })) as Array<{ systemPrompt: string }>;
    return result?.systemPrompt ?? "";
  };

  beforeEach(async () => {
    h = createHarness();
    await h.load(extension);
    h.model = { provider: "anthropic", id: "claude-opus", name: "Opus" };
  });

  it("appends the base block, both style rules, and the model-family rule", async () => {
    const prompt = await compose();
    expect(prompt).toContain("HOST BASE");
    expect(prompt).toContain("sypi:");
    expect(prompt).toContain(TERSE_OUTPUT_RULE);
    expect(prompt).toContain(MINIMAL_SOLUTION_RULE);
    expect(prompt).toContain("Take more autonomy");
  });

  it("reads the live profile: each block switches off and back on", async () => {
    writeProfile({ name: "personal", style: { terseOutput: false }, promptGuidelines: false });
    const off = await compose();
    expect(off).not.toContain(TERSE_OUTPUT_RULE);
    expect(off).not.toContain("trust the edit receipt");
    expect(off).toContain(MINIMAL_SOLUTION_RULE);

    writeProfile({ name: "personal", style: { minimalSolution: false } });
    const other = await compose();
    expect(other).toContain(TERSE_OUTPUT_RULE);
    expect(other).not.toContain(MINIMAL_SOLUTION_RULE);

    writeProfile({ name: "personal" });
    const on = await compose();
    expect(on).toContain(TERSE_OUTPUT_RULE);
    expect(on).toContain(MINIMAL_SOLUTION_RULE);
    expect(on).toContain("trust the edit receipt");
  });

  it("adds the documentation pointer only for a profile that asks for it", async () => {
    expect(await compose()).not.toContain("sypi documentation");

    writeProfile({ name: "personal", promptDocs: true });
    expect(await compose()).toContain("sypi documentation");
  });

  it("composes without a model id rather than failing", async () => {
    h.model = undefined as unknown as Harness["model"];
    const prompt = await compose();
    expect(prompt).toContain("sypi:");
    expect(prompt).not.toContain("Take more autonomy");
  });

  it("leaves the message list alone — project rules are the host's job", async () => {
    const result = (await h.emit("context", {
      type: "context",
      messages: [{ role: "user", content: "go", timestamp: 1 }],
    })) as Array<unknown>;
    expect(result).toEqual([]);
  });

  it.each(PREFIX_MEASUREMENTS)(
    "keeps the all-enabled $modelId prefix inside its measured budget",
    ({ modelId, family, estimate, worstCase }) => {
      const prompt = composeSystemPrompt("", modelId, { ...DEFAULT_SWITCHES, docs: true });
      const measuredFamily = tokenizerFamily(modelId);
      const measuredEstimate = estimateTokens(prompt, measuredFamily);
      const measuredWorstCase = worstCaseTokens(measuredEstimate, measuredFamily);

      expect({
        family: measuredFamily,
        estimate: measuredEstimate,
        worstCase: measuredWorstCase,
      }).toEqual({ family, estimate, worstCase });
      expect(measuredWorstCase).toBeLessThanOrEqual(PROMPT_PREFIX_TOKEN_BUDGET);
    },
  );
});
