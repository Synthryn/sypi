import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  SearchablePicker,
  type ExtensionAPI,
  type ExtensionContext,
} from "@synthryn/sypi-coding-agent/extension-api";
import {
  type Component,
  type RenderContext,
  type RenderedRegion,
  visibleWidth,
} from "@synthryn/sypi-tui";
import { afterEach, describe, expect, it } from "vitest";
import view, {
  capMarkdown,
  findMarkdownFiles,
  MAX_MARKDOWN_CHARS,
  MAX_MARKDOWN_LINES,
} from "./src/index.ts";

interface ToolResult {
  readonly content: Array<{ readonly type: string; readonly text: string }>;
  readonly isError?: boolean;
}

interface RegisteredTool {
  readonly name: string;
  readonly execute: (
    id: string,
    params: { file?: string; content?: string },
    signal: AbortSignal | undefined,
    update: unknown,
    ctx: ExtensionContext,
  ) => Promise<ToolResult>;
}

const roots: string[] = [];

function identity(_role: string, text: string): string {
  return text;
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function temporaryRoot(): string {
  const directory = mkdtempSync(join(tmpdir(), "sypi-view-"));
  roots.push(directory);
  return directory;
}

function pointerContext(regions: RenderedRegion[], rowOffset = 0): RenderContext {
  return {
    publish: (region): void => {
      regions.push({ ...region, row: region.row + rowOffset });
    },
    offset: (rows): RenderContext => pointerContext(regions, rowOffset + rows),
  };
}

function loadHarness(): {
  readonly tools: Map<string, RegisteredTool>;
  readonly commands: Map<
    string,
    { handler: (args: string, ctx: ExtensionContext) => Promise<void> }
  >;
  readonly entries: unknown[];
} {
  const tools = new Map<string, RegisteredTool>();
  const commands = new Map<
    string,
    { handler: (args: string, ctx: ExtensionContext) => Promise<void> }
  >();
  const entries: unknown[] = [];
  const api = {
    registerTool: (tool: unknown): void => {
      const registered = tool as RegisteredTool;
      tools.set(registered.name, registered);
    },
    registerCommand: (
      name: string,
      command: { handler: (args: string, ctx: ExtensionContext) => Promise<void> },
    ): void => {
      commands.set(name, command);
    },
    registerEntryRenderer: (): void => undefined,
    appendEntry: (_type: string, data: unknown): void => {
      entries.push(data);
    },
  } as unknown as ExtensionAPI;
  view(api);
  return { tools, commands, entries };
}

describe("sypi-view package", () => {
  it("caps model input by characters and lines", () => {
    expect(capMarkdown("x".repeat(MAX_MARKDOWN_CHARS + 1)).truncated).toBe(true);
    expect(
      capMarkdown(Array.from({ length: MAX_MARKDOWN_LINES + 1 }, () => "x").join("\n")).truncated,
    ).toBe(true);
  });

  it("finds markdown and skips hidden and generated directories", () => {
    const cwd = temporaryRoot();
    mkdirSync(join(cwd, "docs"), { recursive: true });
    mkdirSync(join(cwd, ".hidden"), { recursive: true });
    mkdirSync(join(cwd, "node_modules"), { recursive: true });
    writeFileSync(join(cwd, "README.md"), "# root");
    writeFileSync(join(cwd, "docs", "guide.markdown"), "# guide");
    writeFileSync(join(cwd, ".hidden", "hidden.md"), "# hidden");
    writeFileSync(join(cwd, "node_modules", "generated.md"), "# generated");
    expect(findMarkdownFiles(cwd)).toEqual(["README.md", "docs/guide.markdown"]);
  });

  it("reads exactly one tool source and rejects ambiguous input", async () => {
    const cwd = temporaryRoot();
    writeFileSync(join(cwd, "README.md"), "# title");
    const tool = loadHarness().tools.get("md");
    if (tool === undefined) throw new Error("md tool not registered");
    const ctx = { cwd } as ExtensionContext;
    await expect(
      tool.execute("tool", { file: "README.md" }, undefined, undefined, ctx),
    ).resolves.toMatchObject({
      content: [{ text: "# title" }],
    });
    await expect(
      tool.execute("tool", { file: "README.md", content: "# other" }, undefined, undefined, ctx),
    ).resolves.toMatchObject({
      isError: true,
    });
  });

  it("uses host scoped settings and standard chooser for display-only command output", async () => {
    const cwd = temporaryRoot();
    writeFileSync(join(cwd, "README.md"), "# title");
    const harness = loadHarness();
    const command = harness.commands.get("md");
    const ctx = {
      cwd,
      hasUI: true,
      readScopedSettings: () => ({ maxMdFiles: 1 }),
      ui: {
        select: async (): Promise<string | undefined> => "README.md",
        notify: (): void => undefined,
      },
    } as unknown as ExtensionContext;
    await command?.handler("", ctx);
    expect(harness.entries).toEqual([
      { markdown: "# title", source: realpathSync(join(cwd, "README.md")) },
    ]);
  });

  it("routes markdown files through the shared searchable picker", async () => {
    const cwd = temporaryRoot();
    writeFileSync(join(cwd, "README.md"), "# title");
    const harness = loadHarness();
    const command = harness.commands.get("md");
    interface BoardOptions {
      readonly factory: (
        tui: { readonly requestRender: () => void },
        theme: {
          readonly fg: (role: string, text: string) => string;
          readonly bg: (role: string, text: string) => string;
          readonly bold: (text: string) => string;
        },
        keybindings: unknown,
        done: (value: string | undefined) => void,
      ) => Component;
    }
    const ctx = {
      cwd,
      hasUI: true,
      readScopedSettings: () => ({ maxMdFiles: 10 }),
      ui: {
        notify: (): void => undefined,
        select: async (): Promise<undefined> => undefined,
        runBoard: async (options: BoardOptions): Promise<{ value: string | undefined }> => {
          let value: string | undefined;
          const board = options.factory(
            { requestRender: (): void => undefined },
            { fg: identity, bg: identity, bold: (text): string => text },
            undefined,
            (next) => {
              value = next;
            },
          );
          expect(board).toBeInstanceOf(SearchablePicker);
          const regions: RenderedRegion[] = [];
          const lines = board.render(20, pointerContext(regions));
          expect(lines.every((line) => visibleWidth(line) <= 20)).toBe(true);
          const fileRegion = regions.find((region) => region.id === "md-file-0");
          expect(fileRegion).toBeDefined();
          fileRegion?.handlePointer({
            kind: "activate",
            row: fileRegion.row,
            column: fileRegion.column,
          });
          return { value };
        },
      },
    } as unknown as ExtensionContext;
    await command?.handler("", ctx);
    expect(harness.entries).toEqual([
      { markdown: "# title", source: realpathSync(join(cwd, "README.md")) },
    ]);
  });
});
