import { beforeEach, describe, expect, it } from "vitest";
import { MINIMAL_SOLUTION_RULE, TERSE_OUTPUT_RULE } from "../../core/style.ts";
import { writeProfile } from "../../core/profile.ts";
import { createHarness, type Harness } from "../../test/harness.ts";
import extension from "./index.ts";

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
});
