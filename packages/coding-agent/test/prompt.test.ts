/**
 * The prompt this project appends: one `sypi:` block whose bullets follow the
 * profile's switches, the model-family rule derived from the model id, and the
 * style rules in prompt order.
 */
import { describe, expect, it } from "vitest";
import {
  composeSystemPrompt,
  DEFAULT_SWITCHES,
  presetFor,
  promptSwitchesFor,
} from "../../../core/prompt.ts";
import { MINIMAL_SOLUTION_RULE, TERSE_OUTPUT_RULE } from "../src/core/session-style.ts";

describe("core/prompt", () => {
  it("defaults every block on and switches each off independently", () => {
    expect(promptSwitchesFor(undefined)).toEqual(DEFAULT_SWITCHES);
    expect(promptSwitchesFor({ name: "p" })).toEqual(DEFAULT_SWITCHES);
    expect(promptSwitchesFor({ name: "p", promptGuidelines: false }).guidelines).toBe(false);
    expect(promptSwitchesFor({ name: "p", promptGuidelines: true }).guidelines).toBe(true);
    expect(promptSwitchesFor({ name: "p", style: { terseOutput: false } })).toEqual({
      guidelines: true,
      terseOutput: false,
      minimalSolution: true,
      docs: false,
    });
  });

  it("keeps the documentation pointer out of the prompt until a profile asks for it", () => {
    expect(promptSwitchesFor({ name: "p" }).docs).toBe(false);
    expect(promptSwitchesFor({ name: "p", promptDocs: true }).docs).toBe(true);
    expect(promptSwitchesFor({ name: "p", promptDocs: false }).docs).toBe(false);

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
    expect(bothOff).not.toContain("Output style");
    expect(bothOff).not.toContain("Solution scope");
    expect(bothOff).toContain("sypi:");
  });

  it("states solution scope once — the ladder owns it, the bullets never restate it", () => {
    const prompt = composeSystemPrompt("", "claude-opus");
    const bulletBlock = prompt.slice(0, prompt.indexOf(TERSE_OUTPUT_RULE));
    expect(bulletBlock).not.toContain("simplest change");
    expect(prompt.split("smallest change that works")).toHaveLength(2);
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
