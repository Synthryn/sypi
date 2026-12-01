import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import type { Configuration } from "./config.ts";

/** A refusal the person can act on: nothing started, or nothing could be shown. */
export class Refusal extends Error {}

/** The command line split like a shell would for quotes and backslashes; nothing else is interpreted. */
export function words(command: string): string[] {
  const out: string[] = [];
  let word = "";
  let started = false;
  let quote = "";
  for (let at = 0; at < command.length; at += 1) {
    const char = command.charAt(at);
    if (quote !== "") {
      if (char === quote) quote = "";
      else if (char === "\\" && quote === '"' && at + 1 < command.length)
        word += command.charAt(++at);
      else word += char;
    } else if (char === '"' || char === "'") {
      quote = char;
      started = true;
    } else if (char === "\\" && at + 1 < command.length) {
      word += command.charAt(++at);
      started = true;
    } else if (/\s/u.test(char)) {
      if (started) out.push(word);
      word = "";
      started = false;
    } else {
      word += char;
      started = true;
    }
  }
  if (quote !== "") throw new Refusal("The command has an unclosed quote.");
  if (started) out.push(word);
  return out;
}

export interface Spec {
  readonly argv: readonly string[];
  /** The command as the panel shows it. */
  readonly label: string;
  /** A port the command itself names (`--port 4000`, `PORT=4000`), before the server says its own. */
  readonly portHint: number | undefined;
}

const LOCKS: readonly (readonly [string, string])[] = [
  ["pnpm-lock.yaml", "pnpm"],
  ["yarn.lock", "yarn"],
  ["bun.lock", "bun"],
  ["bun.lockb", "bun"],
];
const PORT_FLAG = /(?:--port[= ]|\s-p[= ]?|\bPORT=)(\d{2,5})\b/u;

/** The package manager the project's lock file names; npm otherwise. */
export function packageManager(workspace: string): string {
  return LOCKS.find(([file]) => existsSync(join(workspace, file)))?.[1] ?? "npm";
}

/** The command that starts the dev server: the `command` setting, else the first listed package.json script. */
export function detectServer(workspace: string, config: Configuration): Spec {
  if (config.command !== "") {
    const argv = words(config.command);
    if (argv.length === 0) throw new Refusal("The command setting is empty.");
    return { argv, label: config.command, portHint: hint(config.command) };
  }
  let scripts: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(readFileSync(join(workspace, "package.json"), "utf8"));
    const listed =
      typeof parsed === "object" && parsed !== null ? Reflect.get(parsed, "scripts") : undefined;
    scripts =
      typeof listed === "object" && listed !== null
        ? Object.fromEntries(Object.entries(listed))
        : {};
  } catch {
    throw new Refusal(
      "No package.json in the workspace. Set the command setting to the command that starts your server.",
    );
  }
  const name = config.scripts.find((script) => typeof scripts[script] === "string");
  if (name === undefined)
    throw new Refusal(
      `package.json has no ${config.scripts.join(", ")} script. Set the command setting, or name another script in the scripts setting.`,
    );
  const manager = packageManager(workspace);
  return {
    argv: [manager, "run", name],
    label: `${manager} run ${name}`,
    portHint: hint(String(scripts[name])),
  };
}

function hint(text: string): number | undefined {
  const found = Number(PORT_FLAG.exec(text)?.[1]);
  return Number.isInteger(found) && found > 0 && found < 65536 ? found : undefined;
}

/** Plugin processes get no inherited environment, so PATH is usually absent: where tools usually live. */
const DEFAULT_PATH = [
  join(homedir(), ".local/bin"),
  join(homedir(), ".local/share/mise/shims"),
  join(homedir(), ".bun/bin"),
  "/opt/homebrew/bin",
  "/usr/local/bin",
  "/usr/bin",
  "/bin",
];

/** The environment the server gets: a fixed one (no runtime variables), told not to open a browser. */
export function serverEnv(workspace: string, config: Configuration): NodeJS.ProcessEnv {
  const tmp = process.env["TMPDIR"];
  return {
    PATH: [
      join(workspace, "node_modules", ".bin"),
      ...config.pathFolders,
      dirname(process.execPath),
      process.env["PATH"],
      ...DEFAULT_PATH,
    ]
      .filter(Boolean)
      .join(delimiter),
    HOME: homedir(),
    LANG: "C.UTF-8",
    TERM: "dumb",
    NO_COLOR: "1",
    FORCE_COLOR: "0",
    BROWSER: "none",
    ...(tmp === undefined ? {} : { TMPDIR: tmp }),
  };
}
