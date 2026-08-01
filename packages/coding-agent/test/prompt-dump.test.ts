import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DUMP_PROMPT_ENV, dumpPrompt, dumpPromptTarget } from "../../../core/prompt-dump.ts";
import { scratchRoot } from "../../../core/paths.ts";
import { createHarness } from "../../../test/harness.ts";

describe("core/prompt-dump", () => {
  it("is off when the env var is unset or empty", () => {
    createHarness();
    expect(dumpPromptTarget({})).toBeUndefined();
    expect(dumpPromptTarget({ [DUMP_PROMPT_ENV]: "" })).toBeUndefined();
    expect(dumpPromptTarget({ [DUMP_PROMPT_ENV]: "  " })).toBeUndefined();
  });

  it("writes nothing on the hot path when disabled", () => {
    createHarness();
    dumpPrompt("label", "some prompt", {});
    expect(existsSync(join(scratchRoot(), "prompt-dump.txt"))).toBe(false);
  });

  it("a bare on-flag selects the default file under the scratch root", () => {
    createHarness();
    const env = { [DUMP_PROMPT_ENV]: "1" };
    expect(dumpPromptTarget(env)).toBe(join(scratchRoot(), "prompt-dump.txt"));
    dumpPrompt("first", "PROMPT ONE", env);
    const body = readFileSync(join(scratchRoot(), "prompt-dump.txt"), "utf8");
    expect(body).toContain("first");
    expect(body).toContain("PROMPT ONE");
  });

  it("appends successive sections — subagents share env + home, so they stack", () => {
    createHarness();
    const env = { [DUMP_PROMPT_ENV]: "true" };
    dumpPrompt("parent", "PARENT PROMPT", env);
    dumpPrompt("subagent", "CHILD PROMPT", env);
    const body = readFileSync(join(scratchRoot(), "prompt-dump.txt"), "utf8");
    expect(body).toContain("PARENT PROMPT");
    expect(body).toContain("CHILD PROMPT");
    expect(body.indexOf("PARENT PROMPT")).toBeLessThan(body.indexOf("CHILD PROMPT"));
  });

  it("honors an explicit path in the env value", () => {
    const h = createHarness();
    const target = join(h.home, "custom-dump.txt");
    const env = { [DUMP_PROMPT_ENV]: target };
    expect(dumpPromptTarget(env)).toBe(target);
    dumpPrompt("x", "EXPLICIT PATH PROMPT", env);
    expect(readFileSync(target, "utf8")).toContain("EXPLICIT PATH PROMPT");
  });

  it("swallows write errors — a bad target never throws into the request", () => {
    createHarness();
    // Parent path is a file, not a directory: mkdir + append both fail, and the
    // helper must swallow the error rather than break a live request.
    const selfFile = new URL(import.meta.url).pathname;
    const bad = join(selfFile, "nested", "nope.txt");
    expect(existsSync(selfFile)).toBe(true);
    expect(() => dumpPrompt("x", "y", { [DUMP_PROMPT_ENV]: bad })).not.toThrow();
  });
});
