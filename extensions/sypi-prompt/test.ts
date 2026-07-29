import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { MINIMAL_SOLUTION_RULE, TERSE_OUTPUT_RULE, writeProfile } from "../../core/index.ts";
import { createHarness, type Harness } from "../../test/harness.ts";
import extension, { buildSystemPrompt, collectRulesFiles, presetFor } from "./index.ts";

describe("sypi-prompt", () => {
  let h: Harness;

  beforeEach(async () => {
    h = createHarness();
    await h.load(extension);
  });

  it("appends the base block incl. both style rules, plus a per-model preset", async () => {
    h.model = { provider: "anthropic", id: "claude-opus", name: "Opus" };
    const [result] = (await h.emit("before_agent_start", {
      type: "before_agent_start",
      prompt: "hi",
      systemPrompt: "PI BASE",
    })) as Array<{ systemPrompt: string }>;
    expect(result?.systemPrompt).toContain("PI BASE");
    expect(result?.systemPrompt).toContain("sypi:");
    expect(result?.systemPrompt).toContain("Output style — terse:");
    expect(result?.systemPrompt).toContain("Solution scope — smallest change that works:");
    expect(result?.systemPrompt).toContain("Take more autonomy");
  });

  it("appends exactly the three promptGuidelines bullets by default (no profile field)", async () => {
    h.model = { provider: "anthropic", id: "claude-opus", name: "Opus" };
    const [result] = (await h.emit("before_agent_start", {
      type: "before_agent_start",
      prompt: "hi",
      systemPrompt: "PI BASE",
    })) as Array<{ systemPrompt: string }>;
    const prompt = result?.systemPrompt ?? "";
    expect(prompt).toContain("sypi guidelines:");
    expect(prompt).toContain(
      "surveying multiple dirs/repos: one batched command per sweep, never serial per-dir ls/cat",
    );
    expect(prompt).toContain(
      "after an edit, trust the edit receipt: re-read only what the receipt says changed",
    );
    expect(prompt).toContain(
      "cosmetic-only issues (blank lines, spacing): fix once or leave, never loop",
    );
    // exactly one Guidelines heading, exactly three bullets under it — no duplicates.
    expect(prompt.split("sypi guidelines:").length - 1).toBe(1);
    const guidelinesBlock = prompt.slice(prompt.indexOf("sypi guidelines:"));
    expect(guidelinesBlock.split("\n- ").length - 1).toBe(3);
  });

  it("promptGuidelines: false disables the block cleanly; clearing restores the default", async () => {
    h.model = { provider: "anthropic", id: "claude-opus", name: "Opus" };
    writeProfile({ name: "personal", promptGuidelines: false });
    const [off] = (await h.emit("before_agent_start", {
      type: "before_agent_start",
      prompt: "hi",
      systemPrompt: "PI BASE",
    })) as Array<{ systemPrompt: string }>;
    expect(off?.systemPrompt).not.toContain("sypi guidelines:");

    writeProfile({ name: "personal" });
    const [on] = (await h.emit("before_agent_start", {
      type: "before_agent_start",
      prompt: "hi",
      systemPrompt: "PI BASE",
    })) as Array<{ systemPrompt: string }>;
    expect(on?.systemPrompt).toContain("sypi guidelines:");
  });

  it("carries both style rules by default and switches each off independently", async () => {
    h.model = { provider: "anthropic", id: "claude-opus", name: "Opus" };
    const compose = async (): Promise<string> => {
      const [result] = (await h.emit("before_agent_start", {
        type: "before_agent_start",
        prompt: "hi",
        systemPrompt: "PI BASE",
      })) as Array<{ systemPrompt: string }>;
      return result?.systemPrompt ?? "";
    };

    writeProfile({ name: "personal" });
    expect(await compose()).toContain(TERSE_OUTPUT_RULE);
    expect(await compose()).toContain(MINIMAL_SOLUTION_RULE);

    writeProfile({ name: "personal", style: { terseOutput: false } });
    const terseOff = await compose();
    expect(terseOff).not.toContain(TERSE_OUTPUT_RULE);
    expect(terseOff).toContain(MINIMAL_SOLUTION_RULE);

    writeProfile({ name: "personal", style: { minimalSolution: false } });
    const minimalOff = await compose();
    expect(minimalOff).toContain(TERSE_OUTPUT_RULE);
    expect(minimalOff).not.toContain(MINIMAL_SOLUTION_RULE);

    writeProfile({ name: "personal", style: { terseOutput: false, minimalSolution: false } });
    const bothOff = await compose();
    expect(bothOff).not.toContain(TERSE_OUTPUT_RULE);
    expect(bothOff).not.toContain(MINIMAL_SOLUTION_RULE);
    // A switched-off rule leaves nothing behind: no negation, no empty heading.
    expect(bothOff).not.toContain("Output style");
    expect(bothOff).not.toContain("Solution scope");
    expect(bothOff).toContain("sypi:"); // the rest of the prompt is untouched
  });

  it("swaps the model-family rule with the active model, never naming the family", () => {
    expect(presetFor("claude-opus")).toContain("Take more autonomy");
    expect(presetFor("deepseek-chat")).toContain("terser still");
    expect(presetFor("gpt-5")).toContain("apply_patch");
    expect(presetFor("unknown-model")).toBeUndefined();

    const deepseek = buildSystemPrompt("BASE", "deepseek-chat");
    expect(deepseek).toContain("terser still");
    expect(deepseek).not.toContain("Take more autonomy");
    // The rule rides in as one more `sypi:` bullet — it is derived from the
    // model id, so it never advertises a family name or a selectable "preset".
    for (const name of ["Preset", "Claude", "DeepSeek", "GPT", "Kimi"]) {
      expect(deepseek, name).not.toContain(name);
    }
  });

  it("injects nearest rules files via the context hook, once", async () => {
    writeFileSync(join(h.cwd, "AGENTS.md"), "# repo rules\nbe careful");
    const messages = [{ role: "user", content: "do the thing", timestamp: 1 }];
    const [result] = (await h.emit("context", { type: "context", messages })) as Array<{
      messages: Array<{ role: string; content: string }>;
    }>;
    expect(result?.messages[0]?.content).toContain("be careful");
    expect(result?.messages[0]?.content).toContain("AGENTS.md");

    // idempotent: a second pass with rules already present injects nothing new
    const second = (await h.emit("context", {
      type: "context",
      messages: result?.messages ?? [],
    })) as Array<unknown>;
    expect(second[0]).toBeUndefined();
  });

  it("skips rules files the host already inlined, keeps the ones it did not", async () => {
    writeFileSync(join(h.cwd, "AGENTS.md"), "agents rule");
    writeFileSync(join(h.cwd, "CLAUDE.md"), "claude rule");
    await h.emit("before_agent_start", {
      type: "before_agent_start",
      prompt: "hi",
      systemPrompt: "PI BASE",
      systemPromptOptions: {
        contextFiles: [{ path: join(h.cwd, "AGENTS.md"), content: "agents rule" }],
      },
    });

    const [result] = (await h.emit("context", {
      type: "context",
      messages: [{ role: "user", content: "go", timestamp: 1 }],
    })) as Array<{ messages: Array<{ role: string; content: string }> }>;
    const injected = result?.messages[0]?.content ?? "";
    expect(injected).not.toContain("agents rule");
    expect(injected).not.toContain("AGENTS.md");
    expect(injected).toContain("claude rule");
  });

  it("injects everything when the host reports no context files (older host)", async () => {
    writeFileSync(join(h.cwd, "AGENTS.md"), "agents rule");
    await h.emit("before_agent_start", {
      type: "before_agent_start",
      prompt: "hi",
      systemPrompt: "PI BASE",
    });

    const [result] = (await h.emit("context", {
      type: "context",
      messages: [{ role: "user", content: "go", timestamp: 1 }],
    })) as Array<{ messages: Array<{ role: string; content: string }> }>;
    expect(result?.messages[0]?.content ?? "").toContain("agents rule");
  });

  it("merges AGENTS.md (default) plus CLAUDE/GEMINI/CODEX.md when present", async () => {
    writeFileSync(join(h.cwd, "AGENTS.md"), "agents rule");
    writeFileSync(join(h.cwd, "CLAUDE.md"), "claude rule");
    writeFileSync(join(h.cwd, "GEMINI.md"), "gemini rule");
    writeFileSync(join(h.cwd, "CODEX.md"), "codex rule");
    const files = collectRulesFiles(h.cwd);
    expect(files).toContain(join(h.cwd, "AGENTS.md"));
    expect(files).toContain(join(h.cwd, "CLAUDE.md"));
    expect(files).toContain(join(h.cwd, "GEMINI.md"));
    expect(files).toContain(join(h.cwd, "CODEX.md"));
    // AGENTS.md is the default — it leads within a directory.
    expect(files.indexOf(join(h.cwd, "AGENTS.md"))).toBeLessThan(
      files.indexOf(join(h.cwd, "CLAUDE.md")),
    );

    const [result] = (await h.emit("context", {
      type: "context",
      messages: [{ role: "user", content: "go", timestamp: 1 }],
    })) as Array<{ messages: Array<{ role: string; content: string }> }>;
    const injected = result?.messages[0]?.content ?? "";
    expect(injected).toContain("agents rule");
    expect(injected).toContain("claude rule");
    expect(injected).toContain("gemini rule");
    expect(injected).toContain("codex rule");
  });

  it("dedups rules files with identical content, injecting the shared text once", async () => {
    writeFileSync(join(h.cwd, "AGENTS.md"), "# shared rules\nbe careful\n");
    writeFileSync(join(h.cwd, "CLAUDE.md"), "# shared rules\nbe careful\n");
    const [result] = (await h.emit("context", {
      type: "context",
      messages: [{ role: "user", content: "go", timestamp: 1 }],
    })) as Array<{ messages: Array<{ role: string; content: string }> }>;
    const injected = result?.messages[0]?.content ?? "";
    const blockCount = injected.split("<rules source=").length - 1;
    expect(blockCount).toBe(1);
    expect(injected).toContain("be careful");
    // AGENTS.md leads within a directory, so it is the surviving source.
    expect(injected).toContain(join(h.cwd, "AGENTS.md"));
    expect(injected).not.toContain(join(h.cwd, "CLAUDE.md"));
  });

  it("injects both when rules files differ", async () => {
    writeFileSync(join(h.cwd, "AGENTS.md"), "agents specific");
    writeFileSync(join(h.cwd, "CLAUDE.md"), "claude specific");
    const [result] = (await h.emit("context", {
      type: "context",
      messages: [{ role: "user", content: "go", timestamp: 1 }],
    })) as Array<{ messages: Array<{ role: string; content: string }> }>;
    const injected = result?.messages[0]?.content ?? "";
    const blockCount = injected.split("<rules source=").length - 1;
    expect(blockCount).toBe(2);
    expect(injected).toContain("agents specific");
    expect(injected).toContain("claude specific");
  });

  it("picks up GEMINI.md / CODEX.md even without AGENTS.md present", () => {
    // The absent-none case (no error, no injection) is covered end-to-end by
    // "no rules → context hook returns nothing".
    writeFileSync(join(h.cwd, "GEMINI.md"), "gemini only");
    writeFileSync(join(h.cwd, "CODEX.md"), "codex only");
    const files = collectRulesFiles(h.cwd);
    expect(files).toContain(join(h.cwd, "GEMINI.md"));
    expect(files).toContain(join(h.cwd, "CODEX.md"));
    expect(files).not.toContain(join(h.cwd, "AGENTS.md"));
  });

  it("collects rules nearest-last walking up the tree", () => {
    const sub = join(h.cwd, "a", "b");
    mkdirSync(sub, { recursive: true });
    writeFileSync(join(h.cwd, "CLAUDE.md"), "root");
    writeFileSync(join(sub, "AGENTS.md"), "leaf");
    const files = collectRulesFiles(sub);
    expect(files.at(0)).toBe(join(h.cwd, "CLAUDE.md"));
    expect(files.at(-1)).toBe(join(sub, "AGENTS.md"));
  });

  it("expands a rules directory and injects its files (no silent EISDIR no-op)", async () => {
    const rulesDir = join(h.cwd, ".cursor", "rules");
    mkdirSync(rulesDir, { recursive: true });
    writeFileSync(join(rulesDir, "a-style.mdc"), "prefer tabs");
    writeFileSync(join(rulesDir, "b-testing.md"), "write tests first");
    writeFileSync(join(rulesDir, "ignore.txt"), "not a rule file");

    const [result] = (await h.emit("context", {
      type: "context",
      messages: [{ role: "user", content: "go", timestamp: 1 }],
    })) as Array<{ messages: Array<{ role: string; content: string }> }>;
    const injected = result?.messages[0]?.content ?? "";
    expect(injected).toContain("prefer tabs");
    expect(injected).toContain("write tests first");
    expect(injected).not.toContain("not a rule file");
    // sorted within the directory: a-style lands before b-testing
    expect(injected.indexOf("prefer tabs")).toBeLessThan(injected.indexOf("write tests first"));
  });

  it("collectRulesFiles expands a rules directory into its *.md / *.mdc files, sorted", () => {
    const rulesDir = join(h.cwd, ".claude", "rules");
    mkdirSync(rulesDir, { recursive: true });
    writeFileSync(join(rulesDir, "2-second.md"), "b");
    writeFileSync(join(rulesDir, "1-first.mdc"), "a");
    writeFileSync(join(rulesDir, "ignore.txt"), "no");
    const files = collectRulesFiles(h.cwd);
    expect(files).toContain(join(rulesDir, "1-first.mdc"));
    expect(files).toContain(join(rulesDir, "2-second.md"));
    expect(files).not.toContain(join(rulesDir, "ignore.txt"));
    expect(files).not.toContain(rulesDir);
    expect(files.indexOf(join(rulesDir, "1-first.mdc"))).toBeLessThan(
      files.indexOf(join(rulesDir, "2-second.md")),
    );
  });

  it("no rules → context hook returns nothing", async () => {
    const result = (await h.emit("context", {
      type: "context",
      messages: [{ role: "user", content: [{ type: "text", text: "x" }] }],
    })) as Array<unknown>;
    expect(result[0]).toBeUndefined();
  });
});
