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
const ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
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
  readonly commands: ReadonlyMap<string, CommandDefinition>;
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

/** Copy the package without its test files (tests never ship in the tarball). */
function copyPackageWithoutTests(target: string): void {
  cpSync(PACKAGE_DIR, target, {
    recursive: true,
    filter: (source) => !source.endsWith("test.ts") && !source.endsWith("package.test.ts"),
  });
}

afterEach(() => {
  for (const root of temporaryRoots.splice(0)) rmSync(root, { recursive: true, force: true });
  if (initialStateRoot === undefined) delete process.env["SYPI_CODING_AGENT_DIR"];
  else process.env["SYPI_CODING_AGENT_DIR"] = initialStateRoot;
});

describe("sypi-plan package", () => {
  it("ships one self-contained optional package and both official catalog records", () => {
    const cache = mkdtempSync(join(tmpdir(), "sypi-plan-pack-"));
    temporaryRoots.push(cache);
    const packed: unknown = JSON.parse(
      execFileSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts", "--offline"], {
        cwd: PACKAGE_DIR,
        encoding: "utf8",
        env: { ...process.env, npm_config_cache: cache },
      }),
    );
    if (!Array.isArray(packed) || packed.length !== 1)
      throw new Error("plan package did not pack once");
    const record = packed[0] as { files: Array<{ path: string }>; integrity: string };
    const files = record.files.map((file) => file.path);
    // Both entry points and the inlined task runtime ship in the one tarball.
    expect(files).toContain("index.ts");
    expect(files).toContain("gate.ts");
    expect(files).toContain("tasks/index.ts");
    expect(files).toContain("tasks/store.ts");
    expect(files).toContain("package.json");

    const catalog: unknown = JSON.parse(
      readFileSync(join(ROOT, "packages/coding-agent/src/core/catalog/index.json"), "utf8"),
    );
    const entries = (catalog as { extensions: Array<Record<string, unknown>> }).extensions;
    for (const name of ["plan", "tasks"]) {
      const entry = entries.find((candidate) => candidate["name"] === name);
      expect(entry, `catalog entry ${name}`).toBeDefined();
      expect(entry?.["extension"]).toBe("@synthryn/sypi-plan");
      expect(entry?.["source"]).toMatchObject({
        kind: "remote",
        spec: "npm:@synthryn/sypi-plan@0.3.0",
        integrity: record.integrity,
      });
      expect(entry?.["official"]).toBe(true);
    }
    expect(existsSync(join(ROOT, "extensions", "sypi-plan"))).toBe(false);
    expect(existsSync(join(ROOT, "extensions", "sypi-tasks"))).toBe(false);
    for (const file of files.filter((name) => name.endsWith(".ts"))) {
      expect(readFileSync(join(PACKAGE_DIR, file), "utf8")).not.toMatch(/(?:\.\.\/)+core\//u);
    }
  });

  it("loads the copied package without repository core and runs plan + tasks paths", async () => {
    const root = mkdtempSync(join(tmpdir(), "sypi-plan-copy-"));
    temporaryRoots.push(root);
    const copy = join(root, "package");
    copyPackageWithoutTests(copy);
    for (const dependency of ["@synthryn/sypi-coding-agent", "@synthryn/sypi-tui", "typebox"]) {
      linkDependency(root, dependency);
    }
    const manifest: unknown = JSON.parse(readFileSync(join(copy, "package.json"), "utf8"));
    expect(manifest).toMatchObject({
      name: "@synthryn/sypi-plan",
      main: "./index.ts",
      sypi: { extensionApi: ">=0.2 <0.3", extensions: ["index.ts", "tasks/index.ts"] },
    });
    expect(manifest).not.toMatchObject({ peerDependencies: { "@synthryn/sypi-tasks": "0.3.0" } });

    process.env["SYPI_CODING_AGENT_DIR"] = root;
    const planHarness = createIsolatedHarness(root);
    const planEntry = await import(
      `${pathToFileURL(join(copy, "index.ts")).href}?copy=${Date.now()}`
    );
    await planHarness.load(planEntry.default as (api: ExtensionAPI) => Promise<void> | void);
    const drafted = await planHarness.callTool("plan", { op: "draft", steps: ["one", "two"] });
    expect(drafted.isError).not.toBe(true);
    await planHarness.runCommand("plan");
    expect(planHarness.notifications.at(-1)?.message).toContain("not approved");

    const tasksHarness = createIsolatedHarness(root);
    const tasksEntry = await import(
      `${pathToFileURL(join(copy, "tasks/index.ts")).href}?copy=${Date.now()}`
    );
    await tasksHarness.load(tasksEntry.default as (api: ExtensionAPI) => Promise<void> | void);
    const created = await tasksHarness.callTool("tasks", { op: "create", title: "isolated task" });
    expect(created.isError).not.toBe(true);
    expect(created.content[0]?.text).toContain("created");
    expect(tasksHarness.commands.has("tasks")).toBe(true);
  });
});
