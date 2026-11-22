import { realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";

export type Directory =
  | { readonly ok: true; readonly path: string }
  | { readonly ok: false; readonly reason: string };

/** `~`, `~/x` and relative paths (against `base`) resolved to an existing directory's physical path. */
export function resolveDirectory(input: string, base: string): Directory {
  const expanded =
    input === "~" ? homedir() : input.startsWith("~/") ? resolve(homedir(), input.slice(2)) : input;
  const absolute = resolve(base, expanded);
  try {
    const physical = realpathSync(absolute);
    return statSync(physical).isDirectory()
      ? { ok: true, path: physical }
      : { ok: false, reason: `${absolute} is not a directory` };
  } catch {
    return { ok: false, reason: `${absolute} does not exist` };
  }
}
