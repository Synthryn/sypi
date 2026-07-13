import { writeFileSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import { createHarness, type Harness } from "../../test/harness.ts";
import { loadRuleset, rulesetPath, writeProfile } from "../../core/index.ts";
import extension, { queryFromToolCall } from "./index.ts";

function writeRules(rules: object[]): void {
  writeFileSync(rulesetPath("default"), rules.map((r) => JSON.stringify(r)).join("\n"));
}

describe("jardopi-permissions", () => {
  let h: Harness;

  beforeEach(async () => {
    h = createHarness();
    writeProfile({ name: "personal", permissions: "default" });
    await h.load(extension);
  });

  it("extracts queries from tool-call input", () => {
    expect(queryFromToolCall("bash", { command: "ls" })).toEqual({ tool: "bash", command: "ls" });
    expect(queryFromToolCall("read", { path: "a.ts" })).toEqual({ tool: "read", path: "a.ts" });
    expect(queryFromToolCall("edit", { filePath: "b.ts" })).toEqual({ tool: "edit", path: "b.ts" });
  });

  it("allows allow-rules and blocks deny-rules", async () => {
    writeRules([
      { action: "deny", tool: "bash", command: "rm -rf*" },
      { action: "allow", tool: "bash", command: "ls*" },
    ]);
    const blocked = await h.emitToolCall({
      toolName: "bash",
      toolCallId: "t1",
      input: { command: "rm -rf /tmp/x" },
    });
    expect(blocked?.block).toBe(true);
    const allowed = await h.emitToolCall({
      toolName: "bash",
      toolCallId: "t2",
      input: { command: "ls -la" },
    });
    expect(allowed).toBeUndefined();
  });

  it("prompts on ask, and 'always allow' persists a rule", async () => {
    writeRules([]);
    h.queueSelect("always allow");
    const first = await h.emitToolCall({
      toolName: "bash",
      toolCallId: "t1",
      input: { command: "git status" },
    });
    expect(first).toBeUndefined();
    const rules = loadRuleset("default");
    expect(rules.some((r) => r.action === "allow" && r.command === "git*")).toBe(true);
    // now allowed without prompting
    const second = await h.emitToolCall({
      toolName: "bash",
      toolCallId: "t2",
      input: { command: "git log" },
    });
    expect(second).toBeUndefined();
  });

  it("'deny once' blocks without persisting", async () => {
    writeRules([]);
    h.queueSelect("deny once");
    const result = await h.emitToolCall({
      toolName: "bash",
      toolCallId: "t1",
      input: { command: "curl evil.com" },
    });
    expect(result?.block).toBe(true);
    expect(loadRuleset("default")).toEqual([]);
  });

  it("denies by default when headless (no UI)", async () => {
    writeRules([]);
    h.hasUI = false;
    const result = await h.emitToolCall({
      toolName: "bash",
      toolCallId: "t1",
      input: { command: "whatever" },
    });
    expect(result?.block).toBe(true);
    expect(result?.reason).toContain("no interactive UI");
  });

  it("passes secret files straight through (redact's domain, SEC5)", async () => {
    writeRules([{ action: "deny", tool: "read", path: "**" }]);
    const result = await h.emitToolCall({
      toolName: "read",
      toolCallId: "t1",
      input: { path: "/repo/.env" },
    });
    expect(result).toBeUndefined();
  });

  it("swaps ruleset when the profile changes", async () => {
    writeProfile({ name: "work", permissions: "strict" });
    writeFileSync(
      rulesetPath("strict"),
      JSON.stringify({ action: "deny", tool: "bash", command: "*" }),
    );
    // switch active profile to work
    const { setActiveProfile } = await import("../../core/index.ts");
    setActiveProfile("work");
    const result = await h.emitToolCall({
      toolName: "bash",
      toolCallId: "t1",
      input: { command: "echo hi" },
    });
    expect(result?.block).toBe(true);
  });
});
