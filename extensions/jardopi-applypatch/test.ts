import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createHarness, type Harness } from "../../test/harness.ts";
import extension, {
  applyPatch,
  ApplyPatchError,
  isApplyPatchModel,
  parseApplyPatch,
} from "./index.ts";

const GREET = [
  "export function greet(name: string): string {",
  '  return "hi " + name;',
  "}",
  "",
].join("\n");

const UPDATE_PATCH = [
  "*** Begin Patch",
  "*** Update File: greet.ts",
  "@@ export function greet",
  " export function greet(name: string): string {",
  '-  return "hi " + name;',
  '+  return "hello " + name;',
  " }",
  "*** End Patch",
  "",
].join("\n");

describe("parseApplyPatch + applyPatch (pure)", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "applypatch-"));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("applies an Update hunk addressed by context", () => {
    const file = join(dir, "greet.ts");
    writeFileSync(file, GREET);
    const result = applyPatch(parseApplyPatch(UPDATE_PATCH), { cwd: dir });
    expect(result.changes).toEqual([{ op: "update", path: "greet.ts" }]);
    expect(readFileSync(file, "utf8")).toBe(
      ["export function greet(name: string): string {", '  return "hello " + name;', "}", ""].join(
        "\n",
      ),
    );
  });

  it("adds a file, creating nested directories", () => {
    const patch = [
      "*** Begin Patch",
      "*** Add File: src/new/mod.ts",
      "+export const x = 1;",
      "+export const y = 2;",
      "*** End Patch",
    ].join("\n");
    const result = applyPatch(parseApplyPatch(patch), { cwd: dir });
    expect(result.changes).toEqual([{ op: "add", path: "src/new/mod.ts" }]);
    expect(readFileSync(join(dir, "src/new/mod.ts"), "utf8")).toBe(
      "export const x = 1;\nexport const y = 2;\n",
    );
  });

  it("deletes a file", () => {
    const file = join(dir, "gone.ts");
    writeFileSync(file, "bye\n");
    const patch = ["*** Begin Patch", "*** Delete File: gone.ts", "*** End Patch"].join("\n");
    const result = applyPatch(parseApplyPatch(patch), { cwd: dir });
    expect(result.changes).toEqual([{ op: "delete", path: "gone.ts" }]);
    expect(existsSync(file)).toBe(false);
  });

  it("applies a multi-section envelope in order", () => {
    writeFileSync(join(dir, "greet.ts"), GREET);
    writeFileSync(join(dir, "old.ts"), "stale\n");
    const patch = [
      "*** Begin Patch",
      "*** Update File: greet.ts",
      '-  return "hi " + name;',
      '+  return "yo " + name;',
      "*** Add File: added.ts",
      "+export const z = 3;",
      "*** Delete File: old.ts",
      "*** End Patch",
    ].join("\n");
    const result = applyPatch(parseApplyPatch(patch), { cwd: dir });
    expect(result.changes.map((c) => c.op)).toEqual(["update", "add", "delete"]);
    expect(readFileSync(join(dir, "greet.ts"), "utf8")).toContain('"yo " + name');
    expect(readFileSync(join(dir, "added.ts"), "utf8")).toBe("export const z = 3;\n");
    expect(existsSync(join(dir, "old.ts"))).toBe(false);
  });

  it("throws ApplyPatchError on a malformed envelope", () => {
    expect(() => parseApplyPatch("just some text")).toThrow(ApplyPatchError);
    expect(() =>
      parseApplyPatch("*** Begin Patch\n*** Update File: x.ts\ngarbage\n*** End Patch"),
    ).toThrow(ApplyPatchError);
    expect(() => parseApplyPatch("*** Begin Patch\n*** Add File: a.ts\n+ok")).toThrow(
      /missing "\*\*\* End Patch"/,
    );
  });

  it("errors when Update context cannot be located", () => {
    writeFileSync(join(dir, "greet.ts"), GREET);
    const patch = [
      "*** Begin Patch",
      "*** Update File: greet.ts",
      "-  return nonexistent;",
      "+  return other;",
      "*** End Patch",
    ].join("\n");
    expect(() => applyPatch(parseApplyPatch(patch), { cwd: dir })).toThrow(/context not found/);
  });
});

describe("isApplyPatchModel", () => {
  it("is true for OpenAI/Codex models", () => {
    expect(isApplyPatchModel({ provider: "openai", id: "gpt-5", name: "GPT-5" })).toBe(true);
    expect(isApplyPatchModel({ provider: "openai", id: "gpt-5-codex" })).toBe(true);
    expect(isApplyPatchModel({ provider: "custom", id: "codex-mini" })).toBe(true);
    expect(isApplyPatchModel({ provider: "custom", id: "o3" })).toBe(true);
  });

  it("is false for Claude/Opus models and undefined", () => {
    expect(isApplyPatchModel({ provider: "anthropic", id: "claude-opus-4-8", name: "Opus" })).toBe(
      false,
    );
    expect(isApplyPatchModel({ provider: "anthropic", id: "claude-sonnet-5" })).toBe(false);
    expect(isApplyPatchModel(undefined)).toBe(false);
  });
});

describe("jardopi-applypatch extension", () => {
  let h: Harness;

  beforeEach(async () => {
    h = createHarness();
    await h.load(extension);
  });

  it("loads as an extension without throwing and registers one tool", () => {
    expect([...h.tools.keys()]).toEqual(["apply_patch"]);
  });

  it("applies a patch when the model is OpenAI/Codex", async () => {
    h.model = { provider: "openai", id: "gpt-5-codex", name: "GPT-5 Codex" };
    writeFileSync(join(h.cwd, "greet.ts"), GREET);
    const result = await h.callTool("apply_patch", { patch: UPDATE_PATCH });
    expect(result.isError).not.toBe(true);
    expect(result.content[0]?.text).toContain("applied 1 change");
    expect(readFileSync(join(h.cwd, "greet.ts"), "utf8")).toContain('"hello " + name');
  });

  it("defers to hashline (non-error) when the model is not OpenAI/Codex", async () => {
    h.model = { provider: "anthropic", id: "claude-opus-4-8", name: "Opus" };
    writeFileSync(join(h.cwd, "greet.ts"), GREET);
    const result = await h.callTool("apply_patch", { patch: UPDATE_PATCH });
    expect(result.isError).not.toBe(true);
    expect(result.content[0]?.text).toContain("jardopi-hashline");
    // the target file must be untouched — apply_patch did not run
    expect(readFileSync(join(h.cwd, "greet.ts"), "utf8")).toBe(GREET);
  });

  it("returns a clean error on a malformed patch (OpenAI model)", async () => {
    h.model = { provider: "openai", id: "gpt-5", name: "GPT-5" };
    const result = await h.callTool("apply_patch", { patch: "not a patch" });
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain("Begin Patch");
  });

  it("notifies which edit format is active on model_select", async () => {
    h.model = { provider: "openai", id: "gpt-5-codex", name: "GPT-5 Codex" };
    await h.emit("model_select", { type: "model_select" });
    expect(h.notifications.at(-1)?.message).toContain("apply_patch");

    h.model = { provider: "anthropic", id: "claude-opus-4-8", name: "Opus" };
    await h.emit("model_select", { type: "model_select" });
    expect(h.notifications.at(-1)?.message).toContain("jardopi-hashline");
  });
});
