import { spawnSync } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, extname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Configuration } from "./config.ts";

/** Plugin processes get no inherited environment, so PATH is usually absent. */
export const DEFAULT_PATH = "/usr/local/bin:/usr/bin:/bin:/opt/homebrew/bin:/snap/bin";
export const ADAPTERS = ["node", "python"] as const;
export type AdapterId = (typeof ADAPTERS)[number];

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
  launch(program: Program): object;
  attach(target: Target): object;
}
export type Resolved = AdapterSpec | { readonly problem: string };

// The bundle sits next to main.js; a source checkout (tests) runs the one built into dist.
export const NODE_ADAPTER = fileURLToPath(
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

/** Python programs go to debugpy, everything else to the Node adapter. */
export const adapterFor = (program: string): AdapterId =>
  [".py", ".pyw"].includes(extname(program).toLowerCase()) ? "python" : "node";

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
 * plugin runs on; Python needs debugpy already installed. A missing piece is explained, not fetched.
 */
export function resolveAdapter(
  id: AdapterId,
  config: Configuration,
  searchPath = process.env["PATH"],
  script = NODE_ADAPTER,
): Resolved {
  const search = [searchPath, DEFAULT_PATH].filter(Boolean).join(delimiter);
  const tmp = process.env["TMPDIR"];
  const env: Record<string, string> = {
    PATH: search,
    HOME: homedir(),
    LANG: "C.UTF-8",
    PYTHONUNBUFFERED: "1",
    ...(tmp === undefined ? {} : { TMPDIR: tmp }),
  };
  return id === "node" ? node(config, env, script) : python(config, env);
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
