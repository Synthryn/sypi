/**
 * The prompt this project appends: one `sypi:` block whose bullets follow the
 * profile's switches, the model-family rule derived from the model id, and the
 * style rules in prompt order.
 */
import { describe, expect, it } from "vitest";
import { getAgentDir } from "../src/config.ts";
import { writeProfileDocument } from "../src/core/profile.ts";
import {
  composeSessionPrompt as composeSystemPrompt,
  DEFAULT_SESSION_PROMPT_SWITCHES as DEFAULT_SWITCHES,
  readProfilePromptGuidelines,
  readProfilePromptOverrides,
  sessionPromptPreset as presetFor,
} from "../src/core/session-prompt.ts";
import { MINIMAL_SOLUTION_RULE, TERSE_OUTPUT_RULE } from "../src/core/session-style.ts";
import { createHarness } from "../../../test/harness.ts";

describe("session prompt", () => {
  it("defaults every core block on and documentation off", () => {
    expect(DEFAULT_SWITCHES).toEqual({
      guidelines: true,
      terseOutput: true,
      minimalSolution: true,
      docs: false,
    });
  });

  it("keeps the documentation pointer out until its switch is enabled", () => {
    const paths = { readme: "/pkg/README.md", docs: "/pkg/docs", examples: "/pkg/examples" };
    const off = composeSystemPrompt("HOST BASE", "claude-opus", DEFAULT_SWITCHES, paths);
    expect(off).not.toContain("/pkg/docs");
    expect(off).not.toContain("documentation");

    const on = composeSystemPrompt(
      "HOST BASE",
      "claude-opus",
      { ...DEFAULT_SWITCHES, docs: true },
      paths,
    );
    expect(on).toContain("sypi documentation");
    expect(on).toContain("- Docs: /pkg/docs");
    expect(on).toContain("- Examples: /pkg/examples");
    expect(on).toContain("- Overview: /pkg/README.md");
  });

  it("appends the base block, both style rules, and a model-family rule", () => {
    const prompt = composeSystemPrompt("HOST BASE", "claude-opus");
    expect(prompt.startsWith("HOST BASE\n\nsypi:\n")).toBe(true);
    expect(prompt).toContain(TERSE_OUTPUT_RULE);
    expect(prompt).toContain(MINIMAL_SOLUTION_RULE);
    expect(prompt).toContain("Plan briefly, then execute end-to-end.");
  });

  it("renders the guidelines as further bullets of the one block, gated by its switch", () => {
    const on = composeSystemPrompt("", "claude-opus");
    const bulletBlock = on.slice(0, on.indexOf(TERSE_OUTPUT_RULE));
    expect(bulletBlock.split("\n- ")).toHaveLength(9); // 5 standing + 2 guidelines + 1 model
    expect(bulletBlock).toContain("Trust edit receipts");
    // Exactly one heading: the guidelines never buy a second one.
    expect(on.split("sypi:")).toHaveLength(2);

    const off = composeSystemPrompt("", "claude-opus", {
      ...DEFAULT_SWITCHES,
      guidelines: false,
    });
    expect(off).not.toContain("Trust edit receipts");
    expect(off.slice(0, off.indexOf(TERSE_OUTPUT_RULE)).split("\n- ")).toHaveLength(7);
  });

  it("drops a switched-off style rule's text, leaving nothing behind", () => {
    const bothOff = composeSystemPrompt("HOST BASE", "claude-opus", {
      guidelines: true,
      terseOutput: false,
      minimalSolution: false,
      docs: false,
    });
    expect(bothOff).not.toContain("Response discipline");
    expect(bothOff).not.toContain("Change discipline");
    expect(bothOff).toContain("sypi:");
  });

  it("keeps direct output strict without branded modes or repeated summaries", () => {
    expect(TERSE_OUTPUT_RULE).toContain("Answer first.");
    expect(TERSE_OUTPUT_RULE).toContain("List only real peers or steps");
    expect(TERSE_OUTPUT_RULE).toContain("Preserve technical meaning");
    expect(TERSE_OUTPUT_RULE).not.toMatch(/caveman|kiss|ponytail|skimmable|tldr/iu);
  });

  it("keeps minimum-change scope strict without asking the model to narrate it", () => {
    expect(MINIMAL_SOLUTION_RULE).toContain("smallest coherent change");
    expect(MINIMAL_SOLUTION_RULE).toContain("at its root");
    expect(MINIMAL_SOLUTION_RULE).toContain("only for a demonstrated need");
    expect(MINIMAL_SOLUTION_RULE).not.toMatch(/name the rung|explain your choice/iu);
  });

  it("leaves prompt placement and caching to the harness", () => {
    expect(`${TERSE_OUTPUT_RULE}\n${MINIMAL_SOLUTION_RULE}`).not.toMatch(/cache|prompt|token/iu);
  });

  it("swaps the model-family rule with the active model, never naming the family", () => {
    expect(presetFor("claude-opus")).toContain("Plan briefly");
    expect(presetFor("deepseek-chat")).toContain("Prefer code over prose");
    expect(presetFor("gpt-5")).toContain("coordinated patch edits");
    expect(presetFor("kimi-k2")).toContain("structured steps");
    expect(presetFor("unknown-model")).toBeUndefined();

    const deepseek = composeSystemPrompt("BASE", "deepseek-chat");
    expect(deepseek).toContain("Prefer code over prose");
    expect(deepseek).not.toContain("Plan briefly");
    // The rule is derived from the model id, so it never advertises a family
    // name or a selectable "preset".
    for (const name of ["Preset", "Claude", "DeepSeek", "GPT", "Kimi"]) {
      expect(deepseek, name).not.toContain(name);
    }
  });

  it("omits the separator when the host supplies no base prompt", () => {
    expect(composeSystemPrompt("", "unknown-model").startsWith("sypi:\n")).toBe(true);
  });
});

describe("profile prompt guidelines", () => {
  it("is undefined when the field is absent and the built-in defaults apply", () => {
    const h = createHarness();
    const options = { cwd: h.cwd, agentDir: getAgentDir(), projectTrusted: false };
    writeProfileDocument(getAgentDir(), "trusted", {});
    expect(readProfilePromptGuidelines(options)).toBeUndefined();
  });

  it("reads entries with omitted enabled defaulting to on and drops blank or non-object entries", () => {
    const h = createHarness();
    const options = { cwd: h.cwd, agentDir: getAgentDir(), projectTrusted: false };
    writeProfileDocument(getAgentDir(), "trusted", {
      promptGuidelines: [
        { text: "One." },
        { text: "Two.", enabled: false },
        { text: "   " },
        42,
        "legacy-string",
      ],
    });
    expect(readProfilePromptGuidelines(options)).toEqual([
      { text: "One." },
      { text: "Two.", enabled: false },
    ]);
  });

  it("returns an empty list for an empty array so every guideline is disabled", () => {
    const h = createHarness();
    const options = { cwd: h.cwd, agentDir: getAgentDir(), projectTrusted: false };
    writeProfileDocument(getAgentDir(), "trusted", { promptGuidelines: [] });
    expect(readProfilePromptGuidelines(options)).toEqual([]);
  });
});

describe("profile prompt overrides", () => {
  it("reads base and append instructions from the effective profile", () => {
    const h = createHarness();
    const options = { cwd: h.cwd, agentDir: getAgentDir(), projectTrusted: false };
    writeProfileDocument(getAgentDir(), "trusted", {
      prompt: { custom: "  Base instructions  ", append: "Append instructions" },
    });
    expect(readProfilePromptOverrides(options)).toEqual({
      custom: "  Base instructions  ",
      append: "Append instructions",
    });
  });

  it("treats blank layers as inherited", () => {
    const h = createHarness();
    const options = { cwd: h.cwd, agentDir: getAgentDir(), projectTrusted: false };
    writeProfileDocument(getAgentDir(), "trusted", { prompt: { custom: "  ", append: "" } });
    expect(readProfilePromptOverrides(options)).toEqual({});
  });
});
