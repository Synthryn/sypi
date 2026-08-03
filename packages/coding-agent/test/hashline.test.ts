import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { visibleWidth } from "@synthryn/sypi-tui";
import { afterEach, describe, expect, it } from "vitest";
import {
  applyHashlineEdit,
  createHashlineToolDefinition,
  createHashlineToolRenderer,
  lineHash,
  listHashlineAnchors,
  transformHashlineEdit,
} from "../src/core/tools/hashline.ts";
import type { PatchTransactionFs } from "../src/core/tools/patch-transaction.ts";
import type { Theme } from "../src/modes/interactive/theme/theme.ts";

const tempDirs: string[] = [];

async function tempDir(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "sypi-hashline-"));
  tempDirs.push(directory);
  return directory;
}

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe("hashline engine", () => {
  it("lists stable anchors without mutating content", () => {
    const result = listHashlineAnchors("alpha  \nbeta\n", "fixture.ts");
    expect(result.text).toBe(`${lineHash("alpha")}  L1  alpha\n${lineHash("beta")}  L2  beta`);
    expect(result.details).toEqual({ op: "anchors", path: "fixture.ts", startLine: 1, endLine: 2 });
  });

  it("preserves trailing-newline serialization and returns fresh anchors", () => {
    const result = transformHashlineEdit("alpha\nbeta\n", {
      op: "replace",
      path: "fixture.ts",
      anchor: "alpha",
      text: "changed",
    });
    expect(result.content).toBe("changed\nbeta\n");
    expect(result.text).toContain(`${lineHash("changed")}  L1  changed`);
    expect(result.text).toContain(`${lineHash("beta")}  L2  beta`);
  });

  it("fails closed on ambiguous relaxed anchors", () => {
    expect(() =>
      transformHashlineEdit("  target\n    target\n", {
        op: "delete",
        path: "fixture.ts",
        anchor: "target",
      }),
    ).toThrow("2 lines match ignoring whitespace");
  });

  it("rejects relaxed ranges that split a markdown fence", () => {
    const markdown = "  section\n```ts\nconst value = 1;\n```\nafter\n";
    expect(() =>
      transformHashlineEdit(markdown, {
        op: "replace",
        path: "fixture.md",
        anchor: "section",
        endAnchor: "```ts",
        text: "section",
      }),
    ).toThrow("would split the code fence");
  });

  it("leaves files unchanged when transaction validation refuses an edit", async () => {
    const cwd = await tempDir();
    const ambiguousPath = join(cwd, "ambiguous.ts");
    const ambiguous = "  target\n    target\n";
    await writeFile(ambiguousPath, ambiguous);
    await expect(
      applyHashlineEdit({ op: "delete", path: ambiguousPath, anchor: "target" }, { cwd }),
    ).rejects.toThrow("2 lines match ignoring whitespace");
    expect(await readFile(ambiguousPath, "utf8")).toBe(ambiguous);

    const markdownPath = join(cwd, "fixture.md");
    const markdown = "  section\n```ts\nconst value = 1;\n```\nafter\n";
    await writeFile(markdownPath, markdown);
    await expect(
      applyHashlineEdit(
        {
          op: "replace",
          path: markdownPath,
          anchor: "section",
          endAnchor: "```ts",
          text: "section",
        },
        { cwd },
      ),
    ).rejects.toThrow("would split the code fence");
    expect(await readFile(markdownPath, "utf8")).toBe(markdown);
  });

  it("aborts before writing", async () => {
    const cwd = await tempDir();
    const path = join(cwd, "fixture.ts");
    await writeFile(path, "alpha\n");
    const controller = new AbortController();
    controller.abort();
    await expect(
      applyHashlineEdit(
        { op: "replace", path, anchor: "alpha", text: "changed" },
        { cwd, signal: controller.signal },
      ),
    ).rejects.toThrow("aborted");
    expect(await readFile(path, "utf8")).toBe("alpha\n");
  });

  it("restores the original when the signal aborts after a completed write", async () => {
    const cwd = await tempDir();
    const path = join(await realpath(cwd), "fixture.ts");
    const files = new Map([[path, "alpha\n"]]);
    const controller = new AbortController();
    let firstWrite = true;
    const fs: PatchTransactionFs = {
      exists: async (target) => files.has(target),
      read: async (target) => files.get(target) ?? "",
      write: async (target, content) => {
        files.set(target, content);
        if (firstWrite) {
          firstWrite = false;
          controller.abort();
        }
      },
      remove: async (target) => {
        files.delete(target);
      },
    };

    await expect(
      applyHashlineEdit(
        { op: "replace", path, anchor: "alpha", text: "changed" },
        { cwd, fs, signal: controller.signal },
      ),
    ).rejects.toThrow("aborted");
    // Cancellation restores every attempted target (patch-transaction
    // contract), so the completed write is compensated back to the original.
    expect(files.get(path)).toBe("alpha\n");
  });

  it("rolls back when the transaction write fails", async () => {
    const cwd = await tempDir();
    const path = join(await realpath(cwd), "fixture.ts");
    const files = new Map([[path, "alpha\n"]]);
    let failWrite = true;
    const fs: PatchTransactionFs = {
      exists: async (target) => files.has(target),
      read: async (target) => files.get(target) ?? "",
      write: async (target, content) => {
        files.set(target, content);
        if (failWrite) {
          failWrite = false;
          throw new Error("disk full");
        }
      },
      remove: async (target) => {
        files.delete(target);
      },
    };
    await expect(
      applyHashlineEdit({ op: "replace", path, anchor: "alpha", text: "changed" }, { cwd, fs }),
    ).rejects.toThrow("disk full");
    expect(files.get(path)).toBe("alpha\n");
  });

  it("serializes concurrent edits through the canonical mutation queue", async () => {
    const cwd = await tempDir();
    const path = join(await realpath(cwd), "fixture.ts");
    const files = new Map([[path, "alpha\n"]]);
    let releaseFirst: (() => void) | undefined;
    let markFirstEntered: (() => void) | undefined;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const firstEntered = new Promise<void>((resolve) => {
      markFirstEntered = resolve;
    });
    let pauseFirst = true;
    const fs: PatchTransactionFs = {
      exists: async (target) => files.has(target),
      read: async (target) => files.get(target) ?? "",
      write: async (target, content) => {
        if (pauseFirst) {
          pauseFirst = false;
          markFirstEntered?.();
          await firstGate;
        }
        files.set(target, content);
      },
      remove: async (target) => {
        files.delete(target);
      },
    };
    const first = applyHashlineEdit(
      { op: "replace", path, anchor: "alpha", text: "beta" },
      { cwd, fs },
    );
    await firstEntered;
    const second = applyHashlineEdit(
      { op: "replace", path, anchor: "beta", text: "gamma" },
      { cwd, fs },
    );
    const release = releaseFirst;
    if (release === undefined) throw new Error("first write gate was not initialized");
    release();
    await Promise.all([first, second]);
    expect(files.get(path)).toBe("gamma\n");
  });

  it("uses project-write authorization before mutation", async () => {
    const cwd = await tempDir();
    const path = join(cwd, "fixture.ts");
    await writeFile(path, "alpha\n");
    await expect(
      applyHashlineEdit(
        { op: "replace", path, anchor: "alpha", text: "changed" },
        {
          cwd,
          projectWrite: {
            authority: {
              resolveTrust: () => ({ projectRoot: cwd, projectTrusted: false }),
              authorize: () => ({ outcome: "reject", reason: "write denied" }),
            },
          },
        },
      ),
    ).rejects.toThrow("write denied");
    expect(await readFile(path, "utf8")).toBe("alpha\n");
  });

  it("authorizes the canonical target before writing", async () => {
    const cwd = await tempDir();
    const path = join(cwd, "fixture.ts");
    await writeFile(path, "alpha\n");
    let authorized = false;

    await applyHashlineEdit(
      { op: "replace", path, anchor: "alpha", text: "changed" },
      {
        cwd,
        projectWrite: {
          authority: {
            resolveTrust: () => ({ projectRoot: cwd, projectTrusted: true }),
            authorize: async (request) => {
              expect(request.canonicalPath).toBe(await realpath(path));
              expect(request.relativePath).toBe("fixture.ts");
              expect(await readFile(path, "utf8")).toBe("alpha\n");
              authorized = true;
              return { outcome: "allow" };
            },
          },
        },
      },
    );

    expect(authorized).toBe(true);
    expect(await readFile(path, "utf8")).toBe("changed\n");
  });

  it("renders collapsed and expanded tool cards within narrow widths", () => {
    const tool = createHashlineToolDefinition();
    const transferred = {
      ...tool,
      ...createHashlineToolRenderer(),
    };
    const args = { op: "anchors" as const, path: "a/very/long/path/to/fixture.ts" };
    const result = {
      content: [{ type: "text" as const, text: "replaced L1\n12345678  L1  changed" }],
      details: { op: "replace" as const, path: "fixture.ts", startLine: 1, endLine: 1 },
    };
    const theme = {
      fg: (_color: string, text: string) => text,
      bg: (_color: string, text: string) => text,
      bold: (text: string) => text,
    } as unknown as Theme;
    const call = tool.renderCall?.(args, theme, {} as never);
    const collapsed = tool.renderResult?.(result, {} as never, theme, {
      expanded: false,
      isError: false,
    } as never);
    const expanded = tool.renderResult?.(result, {} as never, theme, {
      expanded: true,
      isError: false,
    } as never);
    const transferredCall = transferred.renderCall?.(args, theme, {} as never);
    const transferredCollapsed = transferred.renderResult?.(result, {} as never, theme, {
      expanded: false,
      isError: false,
    } as never);
    const transferredExpanded = transferred.renderResult?.(result, {} as never, theme, {
      expanded: true,
      isError: false,
    } as never);

    for (const component of [call, collapsed, expanded]) {
      for (const line of component?.render(12) ?? [])
        expect(visibleWidth(line)).toBeLessThanOrEqual(12);
    }
    expect(collapsed?.render(40).join("\n")).not.toContain("12345678");
    expect(expanded?.render(40).join("\n")).toContain("12345678");
    expect(transferred.renderShell).toBe(tool.renderShell);
    for (const width of [12, 40]) {
      expect(transferredCall?.render(width)).toEqual(call?.render(width));
      expect(transferredCollapsed?.render(width)).toEqual(collapsed?.render(width));
      expect(transferredExpanded?.render(width)).toEqual(expanded?.render(width));
    }
  });
});
