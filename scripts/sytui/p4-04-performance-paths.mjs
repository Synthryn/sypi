import { existsSync, lstatSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, resolve } from "node:path";

const DEFAULT_STATE_ROOT = `${homedir()}/.sypi`;

export function configuredControlRoot(environment = process.env) {
  return canonicalRoot(
    environment.SYTUI_CONTROL_ROOT ?? environment.SYPI_CODING_AGENT_DIR ?? DEFAULT_STATE_ROOT,
    "SYTUI control root",
  );
}

export function canonicalRoot(value, label) {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    !isAbsolute(value) ||
    value.split(/[\\/]/u).includes("..")
  ) {
    throw new Error(`${label} must be an absolute canonical directory`);
  }
  const root = resolve(value);
  let current = root;
  while (current !== dirname(current)) {
    let stats;
    try {
      stats = lstatSync(current);
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") {
        current = dirname(current);
        continue;
      }
      throw error;
    }
    if (stats.isSymbolicLink()) throw new Error(`${label} must not contain symbolic links`);
    if (!stats.isDirectory()) throw new Error(`${label} must be a directory`);
    current = dirname(current);
  }
  return root;
}

export function assertExistingPath(path) {
  if (!existsSync(path)) throw new Error(`dedicated environment manifest is missing: ${path}`);
}
