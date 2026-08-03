import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { visibleWidth } from "@synthryn/sypi-tui";
import { afterEach, describe, expect, it } from "vitest";
import {
  ApplyPatchError,
  isApplyPatchModel,
  parseApplyPatch,
} from "../src/core/tools/apply-patch.ts";
import { createEditToolDefinition } from "../src/core/tools/edit.ts";
import type { PatchTransactionFs } from "../src/core/tools/patch-transaction.ts";
import type { ExtensionContext } from "../src/core/extensions/types.ts";
import type { Theme } from "../src/modes/interactive/theme/theme.ts";

const tempDirs: string[] = [];

async function tempDir(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "sypi-apply-patch-"));
  tempDirs.push(directory);
  return directory;
}

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

function context(provider: string, id: string): ExtensionContext {
  return { model: { provider, id } } as unknown as ExtensionContext;
}

function definition(cwd: string, allow = true, fs?: PatchTransactionFs) {
  return createEditToolDefinition(cwd, {
    projectWrite: {
      authority: {
        resolveTrust: () => ({ projectRoot: cwd, projectTrusted: true }),
        authorize: () =>
          allow ? { outcome: "allow" } : { outcome: "reject", reason: "write denied" },
      },
    },
    ...(fs === undefined ? {} : { patchFs: fs }),
  });
}

const PATCH = `*** Begin Patch
*** Add File: added.txt
+added
*** Update File: existing.txt
@@
-before
+after
*** Delete File: deleted.txt
*** End Patch`;

describe("edit patch mode", () => {
  it("parses and applies an atomic authorized multi-file patch", async () => {
    const cwd = await tempDir();
    await writeFile(join(cwd, "existing.txt"), "before\n");
    await writeFile(join(cwd, "deleted.txt"), "delete\n");
    const result = await definition(cwd).execute(
      "patch-1",
      { kind: "patch", patch: PATCH },
      undefined,
      undefined,
      context("openai", "gpt-5-codex"),
    );

    expect(result).not.toMatchObject({ isError: true });
    expect(result.details).toEqual({
      changes: [
        { op: "add", path: "added.txt" },
        { op: "update", path: "existing.txt" },
        { op: "delete", path: "deleted.txt" },
      ],
    });
    expect(await readFile(join(cwd, "added.txt"), "utf8")).toBe("added\n");
    expect(await readFile(join(cwd, "existing.txt"), "utf8")).toBe("after\n");
    await expect(readFile(join(cwd, "deleted.txt"), "utf8")).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it("returns invalid patch errors without mutating", async () => {
    const cwd = await tempDir();
    await writeFile(join(cwd, "existing.txt"), "before\n");
    const result = await definition(cwd).execute(
      "patch-2",
      { kind: "patch", patch: "invalid" },
      undefined,
      undefined,
      context("anthropic", "claude"),
    );

    expect(result).toMatchObject({ isError: true });
    expect(await readFile(join(cwd, "existing.txt"), "utf8")).toBe("before\n");
  });

  it("returns an error without mutation when project authority rejects", async () => {
    const cwd = await tempDir();
    await writeFile(join(cwd, "existing.txt"), "before\n");
    const result = await definition(cwd, false).execute(
      "patch-3",
      { kind: "patch", patch: PATCH },
      undefined,
      undefined,
      context("openai", "gpt-5"),
    );

    expect(result).toMatchObject({ isError: true });
    const text = result.content.find(
      (part): part is { type: "text"; text: string } => part.type === "text",
    );
    expect(text?.text).toBe("write denied");
    expect(await readFile(join(cwd, "existing.txt"), "utf8")).toBe("before\n");
  });

  it("does not commit an earlier section when a later section is invalid", async () => {
    const cwd = await tempDir();
    const result = await definition(cwd).execute(
      "patch-atomic-validation",
      {
        kind: "patch",
        patch: `*** Begin Patch
*** Add File: made.ts
+export const made = true;
*** Update File: absent.ts
@@
-before
+after
*** End Patch`,
      },
      undefined,
      undefined,
      context("openai", "gpt-5-codex"),
    );

    expect(result).toMatchObject({ isError: true });
    await expect(readFile(join(cwd, "made.ts"), "utf8")).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("restores every target after a partial write failure", async () => {
    const cwd = await tempDir();
    const canonicalCwd = await realpath(cwd);
    const firstPath = join(canonicalCwd, "first.ts");
    const secondPath = join(canonicalCwd, "second.ts");
    const files = new Map<string, string>([
      [firstPath, "first-before\n"],
      [secondPath, "second-before\n"],
    ]);
    let failOnce = true;
    const writes: string[] = [];
    const fs: PatchTransactionFs = {
      exists: async (path) => files.has(path),
      read: async (path) => files.get(path) ?? "",
      write: async (path, content) => {
        writes.push(path);
        files.set(path, content);
        if (path === secondPath && failOnce) {
          failOnce = false;
          throw new Error("disk full");
        }
      },
      remove: async (path) => {
        files.delete(path);
      },
    };
    const result = await definition(cwd, true, fs).execute(
      "patch-atomic-write",
      {
        kind: "patch",
        patch: `*** Begin Patch
*** Update File: first.ts
@@
-first-before
+first-after
*** Update File: second.ts
@@
-second-before
+second-after
*** End Patch`,
      },
      undefined,
      undefined,
      context("openai", "gpt-5-codex"),
    );

    expect(result).toMatchObject({ isError: true });
    expect(writes).toEqual([firstPath, secondPath, secondPath, firstPath]);
    expect(files).toEqual(
      new Map([
        [firstPath, "first-before\n"],
        [secondPath, "second-before\n"],
      ]),
    );
  });

  it("does not commit any section when cancellation is already requested", async () => {
    const cwd = await tempDir();
    const controller = new AbortController();
    controller.abort();
    const result = await definition(cwd).execute(
      "patch-cancelled",
      {
        kind: "patch",
        patch: `*** Begin Patch
*** Add File: made.ts
+export const made = true;
*** End Patch`,
      },
      controller.signal,
      undefined,
      context("openai", "gpt-5-codex"),
    );

    expect(result).toMatchObject({ isError: true });
    await expect(readFile(join(cwd, "made.ts"), "utf8")).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("keeps parser and model gate deterministic", () => {
    expect(isApplyPatchModel({ provider: "openai", id: "other" })).toBe(true);
    expect(isApplyPatchModel({ provider: "custom", id: "codex-mini" })).toBe(true);
    expect(isApplyPatchModel({ provider: "anthropic", id: "claude" })).toBe(false);
    expect(() =>
      parseApplyPatch("*** Begin Patch\n*** Update File: x\ninvalid\n*** End Patch"),
    ).toThrow(ApplyPatchError);
  });

  it("renders width-safe call and result cards", () => {
    const cwd = "/project";
    const tool = definition(cwd);
    const theme = {
      fg: (_color: string, text: string) => text,
      bg: (_color: string, text: string) => text,
      bold: (text: string) => text,
    } as unknown as Theme;
    const call = tool.renderCall?.({ kind: "patch", patch: PATCH }, theme, { state: {} } as never);
    const result = tool.renderResult?.(
      {
        content: [{ type: "text", text: "done" }],
        details: { changes: [{ op: "add", path: "added.txt" }] },
      },
      {} as never,
      theme,
      { isError: false, state: {} } as never,
    );

    for (const component of [call, result]) {
      for (const line of component?.render(12) ?? [])
        expect(visibleWidth(line)).toBeLessThanOrEqual(12);
    }
  });
});
