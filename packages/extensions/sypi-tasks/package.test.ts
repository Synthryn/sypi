import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { ExtensionAPI, ExtensionContext } from "@synthryn/sypi-coding-agent/extension-api";
import { afterEach, describe, expect, it } from "vitest";

const PACKAGE_DIR = fileURLToPath(new URL(".", import.meta.url));
const ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const temporaryRoots: string[] = [];
const initialStateRoot = process.env["SYPI_CODING_AGENT_DIR"];

interface ToolResult {
  readonly content: Array<{ readonly type: string; readonly text?: string }>;
  readonly isError?: boolean;
}

interface ToolDefinition {
  readonly name: string;
  readonly execute: (
    id: string,
    params: unknown,
    signal: AbortSignal | undefined,
    onUpdate: undefined,
    ctx: ExtensionContext,
  ) => Promise<ToolResult>;
}

interface CommandDefinition {
  readonly handler: (args: string, ctx: ExtensionContext) => Promise<void> | void;
}

function createIsolatedHarness(cwd: string): {
  readonly commands: ReadonlyMap<string, CommandDefinition>;
  readonly load: (factory: (api: ExtensionAPI) => Promise<void> | void) => Promise<void>;
  readonly callTool: (name: string, params: unknown) => Promise<ToolResult>;
  readonly runCommand: (name: string, args?: string) => Promise<void>;
} {
  const tools = new Map<string, ToolDefinition>();
  const commands = new Map<string, CommandDefinition>();
  const ui = {
    notify: (): void => undefined,
    input: async (): Promise<undefined> => undefined,
    select: async (): Promise<undefined> => undefined,
    custom: async (): Promise<undefined> => undefined,
    runBoard: async (): Promise<{ value: undefined }> => ({ value: undefined }),
    setStatus: (): void => undefined,
  };
  const ctx = {
    cwd,
    hasUI: true,
    mode: "tui",
    ui,
    isIdle: (): boolean => true,
    readScopedSettings: (): undefined => undefined,
  } as unknown as ExtensionContext;
  const api = {
    registerTool: (definition: unknown): void => {
      const tool = definition as ToolDefinition;
      tools.set(tool.name, tool);
    },
    registerCommand: (name: string, definition: unknown): void => {
      commands.set(name, definition as CommandDefinition);
    },
    on: (): void => undefined,
    appendEntry: (): void => undefined,
    sendUserMessage: (): void => undefined,
  } as unknown as ExtensionAPI;
  return {
    commands,
    load: async (factory): Promise<void> => factory(api),
    callTool: async (name, params): Promise<ToolResult> => {
      const tool = tools.get(name);
      if (tool === undefined) throw new Error(`tool ${name} was not registered`);
      return tool.execute("isolated", params, undefined, undefined, ctx);
    },
    runCommand: async (name, args = ""): Promise<void> => {
      const command = commands.get(name);
      if (command === undefined) throw new Error(`command ${name} was not registered`);
      await command.handler(args, ctx);
    },
  };
}

function linkDependency(root: string, name: string): void {
  const target = join(ROOT, "node_modules", ...name.split("/"));
  const destination = join(root, "node_modules", ...name.split("/"));
  mkdirSync(dirname(destination), { recursive: true });
  symlinkSync(target, destination, process.platform === "win32" ? "junction" : "dir");
}

afterEach(() => {
  for (const root of temporaryRoots.splice(0)) rmSync(root, { recursive: true, force: true });
  if (initialStateRoot === undefined) delete process.env["SYPI_CODING_AGENT_DIR"];
  else process.env["SYPI_CODING_AGENT_DIR"] = initialStateRoot;
});

describe("sypi-tasks package", () => {
  it("ships one self-contained optional package and official catalog record", () => {
    const cache = mkdtempSync(join(tmpdir(), "sypi-tasks-pack-"));
    temporaryRoots.push(cache);
    const packed: unknown = JSON.parse(
      execFileSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts", "--offline"], {
        cwd: PACKAGE_DIR,
        encoding: "utf8",
        env: { ...process.env, npm_config_cache: cache },
      }),
    );
    if (!Array.isArray(packed) || packed.length !== 1)
      throw new Error("tasks package did not pack once");
    const files = (packed[0] as { files: Array<{ path: string }> }).files.map((file) => file.path);
    expect(files).toContain("index.ts");
    expect(files).toContain("store.ts");
    expect(files).toContain("package.json");
    const catalog: unknown = JSON.parse(
      readFileSync(join(ROOT, "extensions/sypi-ext/index.json"), "utf8"),
    );
    const record = (catalog as { extensions: Array<Record<string, unknown>> }).extensions.find(
      (entry) => entry["extension"] === "@synthryn/sypi-tasks",
    );
    expect(record?.["source"]).toMatchObject({
      kind: "remote",
      spec: "npm:@synthryn/sypi-tasks@0.3.0",
      integrity: (packed[0] as { integrity: string }).integrity,
    });
    expect(record?.["official"]).toBe(true);
    expect(existsSync(join(ROOT, "extensions", "sypi-tasks"))).toBe(false);
    for (const file of files.filter((name) => name.endsWith(".ts"))) {
      expect(readFileSync(join(PACKAGE_DIR, file), "utf8")).not.toMatch(/(?:\.\.\/)+core\//u);
    }
  });

  it("loads copied package without repository core and runs UI plus tool paths", async () => {
    const root = mkdtempSync(join(tmpdir(), "sypi-tasks-copy-"));
    temporaryRoots.push(root);
    const copy = join(root, "package");
    cpSync(PACKAGE_DIR, copy, {
      recursive: true,
      filter: (source) => !source.endsWith("test.ts") && !source.endsWith("package.test.ts"),
    });
    for (const dependency of ["@synthryn/sypi-coding-agent", "@synthryn/sypi-tui", "typebox"]) {
      linkDependency(root, dependency);
    }
    const loaded = await import(`${pathToFileURL(join(copy, "index.ts")).href}?copy=${Date.now()}`);
    process.env["SYPI_CODING_AGENT_DIR"] = root;
    const harness = createIsolatedHarness(root);
    await harness.load(loaded.default as (api: ExtensionAPI) => Promise<void> | void);
    const created = await harness.callTool("tasks", { op: "create", title: "isolated task" });
    expect(created.isError).not.toBe(true);
    expect(created.content[0]?.text).toContain("created");
    await harness.runCommand("tasks");
    expect(harness.commands.has("tasks")).toBe(true);
  });
});
