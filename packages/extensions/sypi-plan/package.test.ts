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
const TASKS_DIR = fileURLToPath(new URL("../sypi-tasks", import.meta.url));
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
  readonly notifications: ReadonlyArray<{ readonly message: string }>;
  readonly load: (factory: (api: ExtensionAPI) => Promise<void> | void) => Promise<void>;
  readonly callTool: (name: string, params: unknown) => Promise<ToolResult>;
  readonly runCommand: (name: string, args?: string) => Promise<void>;
} {
  const tools = new Map<string, ToolDefinition>();
  const commands = new Map<string, CommandDefinition>();
  const notifications: Array<{ message: string }> = [];
  const ui = {
    notify: (message: string): void => {
      notifications.push({ message });
    },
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
    notifications,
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

describe("sypi-plan package", () => {
  it("loads copied plan and task packages without repository core", async () => {
    const root = mkdtempSync(join(tmpdir(), "sypi-plan-copy-"));
    temporaryRoots.push(root);
    const copy = join(root, "plan");
    const taskCopy = join(root, "node_modules", "@synthryn", "sypi-tasks");
    cpSync(PACKAGE_DIR, copy, {
      recursive: true,
      filter: (source) => !source.endsWith("test.ts") && !source.endsWith("package.test.ts"),
    });
    mkdirSync(dirname(taskCopy), { recursive: true });
    cpSync(TASKS_DIR, taskCopy, {
      recursive: true,
      filter: (source) => !source.endsWith("test.ts") && !source.endsWith("package.test.ts"),
    });
    for (const dependency of ["@synthryn/sypi-coding-agent", "@synthryn/sypi-tui", "typebox"]) {
      linkDependency(root, dependency);
    }
    const manifest: unknown = JSON.parse(readFileSync(join(copy, "package.json"), "utf8"));
    expect(manifest).toMatchObject({
      name: "@synthryn/sypi-plan",
      main: "./index.ts",
      sypi: { extensionApi: ">=0.2 <0.3", extensions: ["index.ts"] },
    });
    const catalog: unknown = JSON.parse(
      readFileSync(join(ROOT, "extensions/sypi-ext/index.json"), "utf8"),
    );
    const record = (catalog as { extensions: Array<Record<string, unknown>> }).extensions.find(
      (entry) => entry["extension"] === "@synthryn/sypi-plan",
    );
    expect(record?.["source"]).toMatchObject({
      kind: "remote",
      spec: "npm:@synthryn/sypi-plan@0.3.0",
    });
    expect(record?.["official"]).toBe(true);
    expect(existsSync(join(ROOT, "extensions", "sypi-plan"))).toBe(false);
    expect(readFileSync(join(copy, "index.ts"), "utf8")).not.toMatch(/(?:\.\.\/)+core\//u);
    const loaded = await import(`${pathToFileURL(join(copy, "index.ts")).href}?copy=${Date.now()}`);
    process.env["SYPI_CODING_AGENT_DIR"] = root;
    const harness = createIsolatedHarness(root);
    await harness.load(loaded.default as (api: ExtensionAPI) => Promise<void> | void);
    const drafted = await harness.callTool("plan", { op: "draft", steps: ["one", "two"] });
    expect(drafted.isError).not.toBe(true);
    await harness.runCommand("plan");
    expect(harness.notifications.at(-1)?.message).toContain("not approved");
  });
});
