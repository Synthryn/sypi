import { accessSync, constants, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, isAbsolute, join } from "node:path";
import type { Configuration } from "./config.ts";
import type { Language, Launch } from "./kernel.ts";

/** Plugin processes get no inherited environment, so PATH is usually absent. */
export const DEFAULT_PATH = "/usr/local/bin:/usr/bin:/bin:/opt/homebrew/bin:/snap/bin";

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

export const INSTALL_HINT: Record<Language, string> = {
  python:
    "No python3 found. Install Python 3 or set python in the eval-kernel package settings. SyPi never downloads an interpreter.",
  javascript:
    "No node found. Set node in the eval-kernel package settings. SyPi never downloads an interpreter.",
};

/** The runtime variables the user chose to pass to kernels (host value environmentPassthrough). */
export function passedEnvironment(
  text = process.env["SYPI_PLUGIN_ENVIRONMENT"],
): Record<string, string> {
  if (text === undefined) return {};
  try {
    const value: unknown = JSON.parse(text);
    if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
    return Object.fromEntries(
      Object.entries(value).filter(
        (entry): entry is [string, string] => typeof entry[1] === "string",
      ),
    );
  } catch {
    return {};
  }
}

/**
 * How to start `language`: the configured interpreter, else python3 on the search path or the
 * plugin's own node. The kernel gets a small fixed environment, not the runtime's, plus the
 * variables the user passes through; the fixed entries win so output stays plain and parseable.
 */
export function launchFor(
  language: Language,
  config: Configuration,
  workspace: string,
  searchPath = process.env["PATH"],
  passed = passedEnvironment(),
): Launch | { readonly problem: string } {
  const search = [searchPath, DEFAULT_PATH].filter(Boolean).join(delimiter);
  const wanted = language === "python" ? config.python : config.node;
  const command =
    wanted === undefined
      ? language === "python"
        ? find("python3", search)
        : process.execPath
      : find(wanted, search);
  if (command === undefined)
    return {
      problem:
        wanted === undefined
          ? INSTALL_HINT[language]
          : `${wanted} is not an executable file. ${INSTALL_HINT[language]}`,
    };
  const tmp = process.env["TMPDIR"];
  return {
    command,
    cwd: workspace,
    env: {
      ...passed,
      PATH: search,
      HOME: homedir(),
      LANG: "C.UTF-8",
      TERM: "dumb",
      NO_COLOR: "1",
      PYTHONUNBUFFERED: "1",
      PYTHONIOENCODING: "utf-8",
      MPLBACKEND: "Agg",
      ...(tmp === undefined ? {} : { TMPDIR: tmp }),
    },
  };
}
