import { spawn } from "node:child_process";
import { accessSync, constants, existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import type { Configuration, Mode } from "./config.ts";

/** A refusal before anything was captured; it reaches the model as a result, not a failure. */
export class Refusal extends Error {}

/** Plugin processes get no inherited environment, so PATH is usually absent: where capture tools live. */
const DEFAULT_PATH = [
  "/usr/sbin",
  "/usr/bin",
  "/bin",
  "/usr/local/bin",
  "/opt/homebrew/bin",
  join(homedir(), ".local/bin"),
];
const searchPath = (config: Configuration): string[] =>
  [
    ...config.path,
    ...(config.systemPath
      ? [...(process.env["PATH"] ?? "").split(delimiter), ...DEFAULT_PATH]
      : []),
  ].filter(Boolean);

/** What the capture programs run under: the display session they need, from the settings or the usual places. */
export function captureEnv(config: Configuration): NodeJS.ProcessEnv {
  const env: Record<string, string> = {
    PATH: searchPath(config).join(delimiter),
    HOME: homedir(),
    LANG: "C.UTF-8",
  };
  // The runtime's variables reach a plugin only when the user passes them through.
  const seen: Record<string, string | undefined> = {
    ...process.env,
    ...(JSON.parse(process.env["SYPI_PLUGIN_ENVIRONMENT"] ?? "{}") as Record<string, string>),
  };
  const runtime =
    seen["XDG_RUNTIME_DIR"] ??
    (process.platform === "linux" && process.getuid ? `/run/user/${process.getuid()}` : undefined);
  const guesses: Record<string, string | undefined> = {
    XDG_RUNTIME_DIR: runtime !== undefined && existsSync(runtime) ? runtime : undefined,
    WAYLAND_DISPLAY:
      seen["WAYLAND_DISPLAY"] ??
      (runtime !== undefined && existsSync(join(runtime, "wayland-0")) ? "wayland-0" : undefined),
    DISPLAY: seen["DISPLAY"] ?? (existsSync("/tmp/.X11-unix/X0") ? ":0" : undefined),
    XAUTHORITY: seen["XAUTHORITY"],
  };
  for (const [name, value] of Object.entries(guesses)) if (value !== undefined) env[name] = value;
  for (const entry of config.environment) {
    const at = entry.indexOf("=");
    env[entry.slice(0, at)] = entry.slice(at + 1);
  }
  return env;
}

export interface Outcome {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut: boolean;
  readonly aborted: boolean;
}
type Run = (argv: readonly string[]) => Promise<Outcome>;

const MAX_OUTPUT = 4000;

/** Runs `argv` without a shell, for at most `timeoutMs`; the program is stopped when `signal` aborts. */
export function exec(
  argv: readonly string[],
  options: { env: NodeJS.ProcessEnv; timeoutMs: number; signal?: AbortSignal | undefined },
): Promise<Outcome> {
  const { promise, resolve: done } = Promise.withResolvers<Outcome>();
  const [program = "", ...rest] = argv;
  let stdout = "";
  let stderr = "";
  let timedOut = false;
  const child = spawn(program, rest, { env: options.env, stdio: ["ignore", "pipe", "pipe"] });
  child.stdout.on(
    "data",
    (chunk: Buffer) => void (stdout = (stdout + chunk.toString("utf8")).slice(-MAX_OUTPUT)),
  );
  child.stderr.on(
    "data",
    (chunk: Buffer) => void (stderr = (stderr + chunk.toString("utf8")).slice(-MAX_OUTPUT)),
  );
  const kill = () => void child.kill("SIGTERM");
  const timer = setTimeout(() => {
    timedOut = true;
    kill();
  }, options.timeoutMs);
  options.signal?.addEventListener("abort", kill, { once: true });
  const finish = (code: number | null) => {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", kill);
    done({
      code,
      stdout: stripVTControlCharacters(stdout),
      stderr: stripVTControlCharacters(stderr),
      timedOut,
      aborted: options.signal?.aborted === true,
    });
  };
  child.once("error", (error: NodeJS.ErrnoException) => {
    stderr = error.code === "ENOENT" ? `${basename(program)}: command not found` : error.message;
    finish(null);
  });
  child.once("close", finish);
  return promise;
}

const executable = (path: string) => {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
};
export const findProgram = (program: string, config: Configuration): string | undefined =>
  searchPath(config)
    .map((dir) => join(dir, program))
    .find(executable);

interface Request {
  readonly mode: Mode;
  readonly file: string;
  readonly config: Configuration;
  /** The programs this backend needs, by name, as found. */
  readonly tool: Readonly<Record<string, string>>;
  readonly run: Run;
}
type Capture = (request: Request) => Promise<Outcome>;

interface Backend {
  readonly name: "screencapture" | "grim" | "gnome-screenshot" | "import";
  /** Programs needed to capture anything. */
  readonly needs: readonly string[];
  /** Modes that need one more program besides `needs`. */
  readonly extra?: Readonly<Partial<Record<Mode, string>>>;
  readonly modes: readonly Mode[];
  readonly capture: Capture;
}

const BACKENDS: readonly Backend[] = [
  {
    name: "screencapture",
    needs: ["screencapture"],
    modes: ["region", "window", "screen"],
    capture: ({ mode, file, config, tool, run }) =>
      run([
        tool["screencapture"] ?? "",
        "-x",
        ...(config.cursor ? ["-C"] : []),
        "-t",
        config.format,
        ...(mode === "region" ? ["-i", "-s"] : mode === "window" ? ["-i", "-w"] : []),
        file,
      ]),
  },
  {
    name: "grim",
    needs: ["grim"],
    extra: { region: "slurp" },
    modes: ["region", "screen"],
    capture: async ({ mode, file, config, tool, run }) => {
      const grim = [
        tool["grim"] ?? "",
        ...(config.cursor ? ["-c"] : []),
        "-t",
        config.format === "jpg" ? "jpeg" : "png",
      ];
      if (mode === "screen") return run([...grim, file]);
      // slurp prints the chosen rectangle; Escape leaves it empty and nothing is captured.
      const picked = await run([tool["slurp"] ?? ""]);
      const area = picked.stdout.trim();
      if (picked.code !== 0 || area === "") return { ...picked, code: 0 };
      return run([...grim, "-g", area, file]);
    },
  },
  {
    name: "gnome-screenshot",
    needs: ["gnome-screenshot"],
    modes: ["region", "window", "screen"],
    capture: ({ mode, file, config, tool, run }) =>
      run([
        tool["gnome-screenshot"] ?? "",
        ...(config.cursor ? ["-p"] : []),
        ...(mode === "region" ? ["-a"] : mode === "window" ? ["-w"] : []),
        "-f",
        file,
      ]),
  },
  {
    name: "import",
    needs: ["import"],
    modes: ["region", "window", "screen"],
    capture: ({ mode, file, tool, run }) =>
      run([
        tool["import"] ?? "",
        ...(mode === "screen" ? ["-window", "root"] : mode === "window" ? ["-frame"] : []),
        file,
      ]),
  },
];

const ORDER = {
  darwin: ["screencapture"],
  wayland: ["grim", "gnome-screenshot", "import"],
  x11: ["gnome-screenshot", "import", "grim"],
} as const;

const INSTALL =
  "Install one (macOS has screencapture built in; on Linux grim with slurp for Wayland, gnome-screenshot or ImageMagick's import for X11) or put its folder in `path` in the plugin settings.";

interface Chosen {
  readonly backend: Backend;
  readonly tool: Record<string, string>;
}

export function choose(config: Configuration, mode: Mode, env: NodeJS.ProcessEnv): Chosen {
  const order =
    process.platform === "darwin"
      ? ORDER.darwin
      : env["WAYLAND_DISPLAY"] === undefined
        ? ORDER.x11
        : ORDER.wayland;
  const wanted = config.backend === "auto" ? order : [config.backend];
  let unable: Backend | undefined;
  for (const name of wanted) {
    const backend = BACKENDS.find((item) => item.name === name);
    if (!backend) continue;
    const tool: Record<string, string> = {};
    const programs = [...backend.needs, ...(backend.extra?.[mode] ? [backend.extra[mode]] : [])];
    const missing = programs.filter((program) => {
      const at = findProgram(program, config);
      if (at !== undefined) tool[program] = at;
      return at === undefined;
    });
    if (missing.length > 0) continue;
    if (backend.modes.includes(mode)) return { backend, tool };
    unable ??= backend;
  }
  if (unable)
    throw new Refusal(
      `${unable.name} cannot capture a ${mode}. Choose ${unable.modes.join(" or ")}, or use another capture tool.`,
    );
  throw new Refusal(
    config.backend === "auto"
      ? `No screen capture tool was found. ${INSTALL}`
      : `${config.backend} was not found (or lacks slurp for a region). ${INSTALL}`,
  );
}

export interface Captured {
  readonly status: "captured" | "cancelled";
  readonly backend: string;
}

/** Why a program may have failed: set where SyPi runs this package in the command sandbox. */
const sandboxNote = (): string => {
  const note = process.env["SYPI_PLUGIN_SANDBOX_NOTE"];
  return note === undefined ? "" : ` ${note}`;
};

/**
 * Takes one picture into `file`. Leaving the picker with Escape is `cancelled`, not a failure; a program
 * that exits without a picture is a Refusal carrying what it printed.
 */
export async function capture(
  config: Configuration,
  mode: Mode,
  file: string,
  options: { timeoutMs: number; signal?: AbortSignal | undefined },
): Promise<Captured> {
  const env = captureEnv(config);
  const { backend, tool } = choose(config, mode, env);
  const run: Run = (argv) => exec(argv, { env, ...options });
  const outcome = await backend.capture({ mode, file, config, tool, run });
  if (outcome.aborted) return { status: "cancelled", backend: backend.name };
  if (outcome.timedOut)
    throw new Refusal(
      `${backend.name} waited ${Math.round(options.timeoutMs / 1000)} s and no picture was taken. Raise timeoutSeconds in the plugin settings if you need longer.`,
    );
  const made = existsSync(file) && statSync(file).size > 0;
  if (made) return { status: "captured", backend: backend.name };
  if (outcome.code === 0) return { status: "cancelled", backend: backend.name };
  const said = (outcome.stderr || outcome.stdout).trim().split("\n").slice(-3).join(" ");
  throw new Refusal(
    `${backend.name} took no picture${said === "" ? "" : `: ${said}`}. Capture needs a desktop session on this machine${
      process.platform === "darwin"
        ? " and Screen Recording permission for the terminal running SyPi"
        : ""
    }.${sandboxNote()}`,
  );
}
