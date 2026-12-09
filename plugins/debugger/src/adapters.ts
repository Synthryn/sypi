import { spawnSync } from "node:child_process";
import { accessSync, constants, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, extname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Configuration } from "./config.ts";

/** Plugin processes get no inherited environment, so PATH is usually absent. */
export const DEFAULT_PATH = "/usr/local/bin:/usr/bin:/bin:/opt/homebrew/bin:/snap/bin";
export const ADAPTERS = ["node", "python", "lldb-dap", "gdb", "dlv", "rdbg"] as const;
/** A built-in adapter name or one defined in the workspace's `.sypi/dap.json`. */
export type AdapterId = string;

export interface Program {
  readonly program: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>;
  readonly stopOnEntry: boolean;
}
export interface Target {
  readonly host: string;
  readonly port: number;
}
/** How to start one debug adapter and what to ask it. */
export interface AdapterSpec {
  readonly id: AdapterId;
  readonly label: string;
  readonly command: string;
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string>>;
  /** The adapter serves DAP on a TCP port it announces (`listening at HOST:PORT`) instead of stdio. */
  readonly listen?: boolean;
  /** Extra command-line words that depend on the program (adapters that start it themselves). */
  argv?: (program: Program) => string[];
  launch: (program: Program) => object;
  /** Attach to an inspector or debugpy port; absent when the adapter cannot. */
  attach?: (target: Target) => object;
  /** Attach to a running process by id; absent when the adapter cannot. */
  attachPid?: (pid: number) => object;
}
export type Resolved = AdapterSpec | { readonly problem: string };

// The bundle sits next to main.js; a source checkout (tests) runs the one built into dist.
const NODE_ADAPTER = fileURLToPath(
  new URL(
    import.meta.url.endsWith(".ts") ? "../dist/node-adapter.js" : "./node-adapter.js",
    import.meta.url,
  ),
);

const runnable = (path: string): boolean => {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
};

/** The first directory on `search` that holds an executable `name`, or the path itself when it has one. */
export function find(name: string, search: string): string | undefined {
  if (isAbsolute(name) || name.includes("/")) return runnable(name) ? name : undefined;
  for (const directory of search.split(delimiter).filter(Boolean)) {
    const candidate = join(directory, name);
    if (runnable(candidate)) return candidate;
  }
  return undefined;
}

const BY_EXTENSION: Readonly<Record<string, AdapterId>> = {
  ".py": "python",
  ".pyw": "python",
  ".go": "dlv",
  ".rb": "rdbg",
  ...Object.fromEntries(
    [".c", ".cc", ".cpp", ".cxx", ".m", ".mm", ".rs", ".zig", ".swift"].map((e) => [e, "lldb-dap"]),
  ),
};

/** Source files go to their language's debugger, everything else to the Node adapter. */
export const adapterFor = (program: string): AdapterId =>
  BY_EXTENSION[extname(program).toLowerCase()] ?? "node";

/** A debugger that runs native code; found on the search path, never fetched. */
interface Native {
  readonly label: string;
  readonly commands: readonly string[];
  readonly args: readonly string[];
  readonly install: string;
  readonly listen?: boolean;
  argv?: (program: Program) => string[];
  launch: (program: Program) => object;
  attachPid?: (pid: number) => object;
  /** A reason the binary found is unusable, when it is. */
  check?: (command: string, env: Record<string, string>) => string | undefined;
}

const lines = (env: Readonly<Record<string, string>>) =>
  Object.entries(env).map(([name, value]) => `${name}=${value}`);

const NATIVE: Readonly<Record<string, Native>> = {
  "lldb-dap": {
    label: "LLDB (lldb-dap)",
    commands: ["lldb-dap", "lldb-vscode"],
    args: [],
    install:
      "Install it with the Xcode command line tools (`xcode-select --install`) or LLVM (`brew install llvm`, `apt install lldb`)",
    launch: (p) => ({
      program: p.program,
      args: p.args,
      cwd: p.cwd,
      env: lines(p.env),
      stopOnEntry: p.stopOnEntry,
    }),
    attachPid: (pid) => ({ pid }),
  },
  gdb: {
    label: "GDB (gdb --interpreter=dap)",
    commands: ["gdb"],
    args: ["--interpreter=dap"],
    install: "Install gdb 14 or newer (`brew install gdb`, `apt install gdb`)",
    check(command, env) {
      const first = spawnSync(command, ["--version"], {
        env,
        timeout: 15000,
        encoding: "utf8",
      }).stdout?.split("\n")[0];
      const major = Number(Array.from(first?.matchAll(/(\d+)\.\d+/gu) ?? []).at(-1)?.[1]);
      return major >= 14
        ? undefined
        : `${command} is ${first?.trim() || "of unknown version"}; the DAP interface needs gdb 14 or newer (\`brew install gdb\`, \`apt install gdb\`).`;
    },
    launch: (p) => ({
      program: p.program,
      args: p.args,
      cwd: p.cwd,
      env: p.env,
      stopAtBeginningOfMainSubprogram: p.stopOnEntry,
    }),
    attachPid: (pid) => ({ pid }),
  },
  dlv: {
    label: "Delve (dlv dap)",
    commands: ["dlv"],
    args: ["dap", "--listen=127.0.0.1:0"],
    listen: true,
    install: "Install it with `go install github.com/go-delve/delve/cmd/dlv@latest`",
    launch: (p) => ({
      mode: p.program.endsWith(".go") ? "debug" : "exec",
      program: p.program,
      args: p.args,
      cwd: p.cwd,
      env: p.env,
      stopOnEntry: p.stopOnEntry,
    }),
    attachPid: (pid) => ({ mode: "local", processId: pid }),
  },
  // rdbg starts the script itself, so it is part of the command line.
  rdbg: {
    label: "Ruby (rdbg)",
    commands: ["rdbg"],
    args: ["--open", "--command", "--"],
    install: "Install it with `gem install debug`",
    argv: (p) => [...(p.program.endsWith(".rb") ? ["ruby"] : []), p.program, ...p.args],
    launch: (p) => ({ type: "rdbg", request: "launch", cwd: p.cwd, stopOnEntry: p.stopOnEntry }),
  },
};

/** Where Xcode keeps lldb-dap when it is not on the search path. */
const xcrun = (name: string, env: Record<string, string>): string | undefined => {
  if (process.platform !== "darwin") return undefined;
  const found = spawnSync("xcrun", ["-f", name], { env, timeout: 15000, encoding: "utf8" });
  return found.status === 0 ? found.stdout.trim() || undefined : undefined;
};

function native(id: string, tool: Native, env: Record<string, string>): Resolved {
  const search = env["PATH"] ?? "";
  const command =
    tool.commands.map((name) => find(name, search)).find((path) => path !== undefined) ??
    (id === "lldb-dap" ? xcrun("lldb-dap", env) : undefined);
  if (command === undefined)
    return {
      problem: `${id} was not found on PATH. ${tool.install}. SyPi never downloads a debugger.`,
    };
  const unusable = tool.check?.(command, env);
  if (unusable !== undefined) return { problem: unusable };
  return {
    id,
    label: tool.label,
    command,
    args: tool.args,
    env,
    ...(tool.listen === true ? { listen: true } : {}),
    ...(tool.argv === undefined ? {} : { argv: tool.argv }),
    launch: tool.launch,
    ...(tool.attachPid === undefined ? {} : { attachPid: tool.attachPid }),
  };
}

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * An adapter defined in `.sypi/dap.json`, a map of name to `{command, args?, listen?, launch?,
 * attach?}` where `launch` and `attach` are default request fields. `undefined` when the file has
 * no such name; a project entry replaces a built-in of the same name.
 */
function custom(id: string, workspace: string, env: Record<string, string>): Resolved | undefined {
  const file = join(workspace, ".sypi", "dap.json");
  let all: unknown;
  try {
    if (statSync(file).size > 65536) return { problem: `${file} is larger than 64 KB` };
    all = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    return error instanceof SyntaxError
      ? { problem: `${file} is not valid JSON: ${error.message}` }
      : undefined;
  }
  const entry = record(all) ? all[id] : undefined;
  if (entry === undefined) return undefined;
  const bad = (why: string): Resolved => ({ problem: `.sypi/dap.json adapter ${id}: ${why}` });
  if (!record(entry) || typeof entry["command"] !== "string" || entry["command"] === "")
    return bad("needs a command");
  const args = entry["args"] ?? [];
  if (!Array.isArray(args) || args.some((arg) => typeof arg !== "string"))
    return bad("args must be a list of texts");
  for (const key of ["launch", "attach"])
    if (entry[key] !== undefined && !record(entry[key])) return bad(`${key} must be an object`);
  const wanted = entry["command"].includes("/")
    ? resolve(workspace, entry["command"])
    : entry["command"];
  const command = find(wanted, env["PATH"] ?? "");
  if (command === undefined)
    return bad(
      `${entry["command"]} was not found on PATH. Install it or fix command in .sypi/dap.json.`,
    );
  const launch = entry["launch"] ?? {};
  const attach = entry["attach"] ?? {};
  return {
    id,
    label: `${id} (.sypi/dap.json)`,
    command,
    args: args as string[],
    env,
    ...(entry["listen"] === true ? { listen: true } : {}),
    launch: (p) => ({
      ...launch,
      program: p.program,
      args: p.args,
      cwd: p.cwd,
      env: p.env,
      stopOnEntry: p.stopOnEntry,
    }),
    attach: (t) => ({ ...attach, host: t.host, port: t.port }),
    attachPid: (pid) => ({ ...attach, pid }),
  };
}

function node(config: Configuration, env: Record<string, string>, script: string): Resolved {
  const command =
    config.node === undefined ? process.execPath : find(config.node, env["PATH"] ?? "");
  if (command === undefined)
    return {
      problem: `${config.node} is not an executable file. Set node in the debugger package settings; SyPi never downloads an interpreter.`,
    };
  return {
    id: "node",
    label: "Node.js (built-in inspector adapter)",
    command,
    args: [script],
    env,
    launch: (p) => ({
      program: p.program,
      args: p.args,
      cwd: p.cwd,
      env: p.env,
      stopOnEntry: p.stopOnEntry,
      runtimeExecutable: command,
    }),
    attach: (t) => ({ host: t.host, port: t.port }),
  };
}

function python(config: Configuration, env: Record<string, string>): Resolved {
  const command = find(config.python ?? "python3", env["PATH"] ?? "");
  if (command === undefined)
    return {
      problem:
        "No python3 found, and debugging Python needs it. Install Python 3 with debugpy (`python3 -m pip install debugpy`) or set python in the debugger package settings. SyPi never downloads a debugger.",
    };
  const probe = spawnSync(command, ["-c", "import debugpy"], { env, timeout: 15000 });
  if (probe.status !== 0)
    return {
      problem: `debugpy is not installed for ${command}. Install it with \`${command} -m pip install debugpy\` (SyPi never downloads a debugger), or point python at an interpreter that has it.`,
    };
  return {
    id: "python",
    label: "Python (debugpy)",
    command,
    args: ["-m", "debugpy.adapter"],
    env,
    launch: (p) => ({
      type: "python",
      request: "launch",
      program: p.program,
      args: p.args,
      cwd: p.cwd,
      env: p.env,
      stopOnEntry: p.stopOnEntry,
      console: "internalConsole",
      python: [command],
      justMyCode: config.justMyCode,
    }),
    attach: (t) => ({
      type: "python",
      request: "attach",
      connect: { host: t.host, port: t.port },
      justMyCode: config.justMyCode,
    }),
  };
}

/**
 * The adapter for `id`: the Node one is built into the plugin and runs on the interpreter the
 * plugin runs on; the others must already be installed (Python needs debugpy too). A missing piece
 * is explained, not fetched. `searchPath` replaces the default search path when given.
 */
export function resolveAdapter(
  id: AdapterId,
  config: Configuration,
  searchPath?: string,
  script = NODE_ADAPTER,
  workspace?: string,
): Resolved {
  const search =
    searchPath ??
    [process.env["PATH"], DEFAULT_PATH, join(homedir(), "go", "bin")]
      .filter(Boolean)
      .join(delimiter);
  const tmp = process.env["TMPDIR"];
  const env: Record<string, string> = {
    PATH: search,
    HOME: homedir(),
    LANG: "C.UTF-8",
    PYTHONUNBUFFERED: "1",
    ...(tmp === undefined ? {} : { TMPDIR: tmp }),
  };
  const defined = workspace === undefined ? undefined : custom(id, workspace, env);
  if (defined !== undefined) return defined;
  const tool = NATIVE[id];
  if (tool !== undefined) return native(id, tool, env);
  if (id === "node") return node(config, env, script);
  if (id === "python") return python(config, env);
  return {
    problem: `Unknown adapter ${id}. Choose one of: ${ADAPTERS.join(", ")}, or a name defined in .sypi/dap.json.`,
  };
}

/** One line per adapter for the panel: ready, or what is missing. */
export function availability(
  config: Configuration,
): { id: AdapterId; ready: boolean; note: string }[] {
  return ADAPTERS.map((id) => {
    const found = resolveAdapter(id, config);
    return "problem" in found
      ? { id, ready: false, note: found.problem }
      : { id, ready: true, note: found.label };
  });
}
