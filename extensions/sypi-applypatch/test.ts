import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ExtensionAPI, ExtensionContext } from "@synthryn/sypi-coding-agent";
import { createHarness, type Harness, type ModelInfo } from "../../test/harness.ts";
import extension, {
  applyPatch,
  ApplyPatchError,
  isApplyPatchModel,
  nextActiveTools,
  parseApplyPatch,
  type PatchFs,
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

  it("leaves every target unchanged when a later section cannot be prepared", () => {
    writeFileSync(join(dir, "greet.ts"), GREET);
    const patch = [
      "*** Begin Patch",
      "*** Update File: greet.ts",
      '-  return "hi " + name;',
      '+  return "hello " + name;',
      "*** Update File: missing.ts",
      "-old",
      "+new",
      "*** End Patch",
    ].join("\n");
    expect(() => applyPatch(parseApplyPatch(patch), { cwd: dir })).toThrow(/does not exist/);
    expect(readFileSync(join(dir, "greet.ts"), "utf8")).toBe(GREET);
  });

  it("rolls back earlier targets when a filesystem write fails", () => {
    const first = join(dir, "first.ts");
    const second = join(dir, "second.ts");
    writeFileSync(first, "old first\n");
    writeFileSync(second, "old second\n");
    let fail = true;
    const fs: PatchFs = {
      exists: existsSync,
      read: (path) => readFileSync(path, "utf8"),
      write: (path, data) => {
        if (path === second && fail) {
          fail = false;
          throw new Error("ENOSPC");
        }
        writeFileSync(path, data);
      },
      remove: (path) => rmSync(path),
      mkdirp: (path) => mkdirSync(path, { recursive: true }),
    };
    const patch = [
      "*** Begin Patch",
      "*** Update File: first.ts",
      "-old first",
      "+new first",
      "*** Update File: second.ts",
      "-old second",
      "+new second",
      "*** End Patch",
    ].join("\n");
    expect(() => applyPatch(parseApplyPatch(patch), { cwd: dir, fs })).toThrow(
      /all targets restored/,
    );
    expect(readFileSync(first, "utf8")).toBe("old first\n");
    expect(readFileSync(second, "utf8")).toBe("old second\n");
  });

  it("removes a partially written new target but keeps its created directory", () => {
    const nested = join(dir, "generated", "new.ts");
    let fail = true;
    const fs: PatchFs = {
      exists: existsSync,
      read: (path) => readFileSync(path, "utf8"),
      write: (path, data) => {
        if (path === nested && fail) {
          fail = false;
          writeFileSync(path, data.slice(0, 4));
          throw new Error("ENOSPC");
        }
        writeFileSync(path, data);
      },
      remove: (path) => rmSync(path),
      mkdirp: (path) => mkdirSync(path, { recursive: true }),
    };
    const patch = [
      "*** Begin Patch",
      "*** Add File: generated/new.ts",
      "+complete file",
      "*** End Patch",
    ].join("\n");
    expect(() => applyPatch(parseApplyPatch(patch), { cwd: dir, fs })).toThrow(
      /all targets restored/,
    );
    expect(existsSync(nested)).toBe(false);
    expect(existsSync(join(dir, "generated"))).toBe(true);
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

describe("sypi-applypatch extension", () => {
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
    expect(result.content[0]?.text).toContain("sypi-hashline");
    // the target file must be untouched; apply_patch did not run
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
    expect(h.notifications.at(-1)?.message).toContain("sypi-hashline");
  });
});

const CODEX_MODEL: ModelInfo = { provider: "openai", id: "gpt-5-codex", name: "GPT-5 Codex" };
const CLAUDE_MODEL: ModelInfo = { provider: "anthropic", id: "claude-opus-4-8", name: "Opus" };

interface ActiveToolsFake {
  api: ExtensionAPI;
  active(): string[];
  emit(event: string, ctx: ExtensionContext): Promise<void>;
}

/**
 * A pi double that really tracks the active set: the shared harness stubs
 * `setActiveTools` to a no-op, so it cannot observe this gating. `registerTool`
 * appends the name because the host auto-activates a tool entering the registry.
 */
function activeToolsFake(others: readonly string[]): ActiveToolsFake {
  type Handler = (event: unknown, ctx: ExtensionContext) => unknown;
  const handlers = new Map<string, Handler[]>();
  let active: string[] = [...others];
  // Same seam the harness uses: a partial surface cast once.
  const api = {
    registerTool: (definition: { name: string }): void => {
      if (!active.includes(definition.name)) active.push(definition.name);
    },
    on: (event: string, handler: Handler): void => {
      const list = handlers.get(event) ?? [];
      list.push(handler);
      handlers.set(event, list);
    },
    getActiveTools: (): string[] => [...active],
    setActiveTools: (toolNames: readonly string[]): void => {
      active = [...toolNames];
    },
  } as unknown as ExtensionAPI;
  return {
    api,
    active: (): string[] => [...active],
    emit: async (event, ctx): Promise<void> => {
      for (const handler of handlers.get(event) ?? []) await handler({ type: event }, ctx);
    },
  };
}

describe("apply_patch active-set gating", () => {
  let h: Harness;
  let fake: ActiveToolsFake;

  beforeEach(() => {
    h = createHarness();
    fake = activeToolsFake(["read", "edit"]);
    extension(fake.api);
  });

  it("auto-activates on registration, matching the host", () => {
    expect(fake.active()).toEqual(["read", "edit", "apply_patch"]);
  });

  it("drops apply_patch from the active set for a non-Codex model", async () => {
    h.model = CLAUDE_MODEL;
    await fake.emit("session_start", h.ctx);
    expect(fake.active()).toEqual(["read", "edit"]);
  });

  it("keeps apply_patch active for a Codex model", async () => {
    h.model = CODEX_MODEL;
    await fake.emit("session_start", h.ctx);
    expect(fake.active()).toContain("apply_patch");
  });

  it("moves apply_patch in and out on a mid-session model switch", async () => {
    h.model = CLAUDE_MODEL;
    await fake.emit("session_start", h.ctx);
    expect(fake.active()).not.toContain("apply_patch");

    h.model = CODEX_MODEL;
    await fake.emit("model_select", h.ctx);
    expect(fake.active()).toContain("apply_patch");

    h.model = CLAUDE_MODEL;
    await fake.emit("model_select", h.ctx);
    expect(fake.active()).not.toContain("apply_patch");
  });

  it("reasserts the deactivation after a reload reactivates every tool", async () => {
    h.model = CLAUDE_MODEL;
    await fake.emit("session_start", h.ctx);
    fake.api.setActiveTools([...fake.active(), "apply_patch"]);
    await fake.emit("session_start", h.ctx);
    expect(fake.active()).toEqual(["read", "edit"]);
  });

  it("never widens a tool set another extension replaced", async () => {
    h.model = CLAUDE_MODEL;
    await fake.emit("session_start", h.ctx);
    fake.api.setActiveTools(["read", "grep"]);
    h.model = CODEX_MODEL;
    await fake.emit("model_select", h.ctx);
    expect(fake.active()).toEqual(["read", "grep"]);
  });

  it("still narrows a replaced set that granted apply_patch off-model", async () => {
    fake.api.setActiveTools(["read", "apply_patch"]);
    h.model = CLAUDE_MODEL;
    await fake.emit("model_select", h.ctx);
    expect(fake.active()).toEqual(["read"]);
  });
});

describe("nextActiveTools", () => {
  it("leaves a set that already matches the model alone", () => {
    expect(nextActiveTools(["read", "apply_patch"], true, undefined)).toBeUndefined();
    expect(nextActiveTools(["read"], false, undefined)).toBeUndefined();
  });

  it("widens only the set it last installed", () => {
    expect(nextActiveTools(["read"], true, ["read"])).toEqual(["read", "apply_patch"]);
    expect(nextActiveTools(["read"], true, ["read", "grep"])).toBeUndefined();
    expect(nextActiveTools(["read"], true, undefined)).toBeUndefined();
  });

  it("recognises its own set regardless of order", () => {
    expect(nextActiveTools(["edit", "read"], true, ["read", "edit"])).toEqual([
      "edit",
      "read",
      "apply_patch",
    ]);
  });

  it("narrows any set, recognised or not", () => {
    expect(nextActiveTools(["read", "apply_patch"], false, undefined)).toEqual(["read"]);
    expect(nextActiveTools(["apply_patch"], false, ["x", "y"])).toEqual([]);
  });
});
