import { realpathSync, rmSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { readPrivateJson, writePrivateJsonAtomic } from "../storage/private-files.ts";

// One state directory serves one live runtime, and that runtime serves one workspace. The
// record lets a launcher refuse to attach a session for another workspace to it.
const RECORD = "runtime-workspace.json";
const MAX_BYTES = 8192;

/**
 * Identifies the build of the program at `entry` (a rebuild changes it). A runtime records its own
 * entry's stamp; a client compares it with the entry it would start, to notice a runtime that
 * outlived an upgrade.
 */
export function buildStamp(entry: string): string {
  try {
    const { mtimeMs, size } = statSync(entry);
    return `${Math.trunc(mtimeMs)}:${size}`;
  } catch {
    return "";
  }
}

export function recordRuntimeWorkspace(stateDirectory: string, workspaceDirectory: string): void {
  writePrivateJsonAtomic(
    resolve(stateDirectory, RECORD),
    {
      workspaceDirectory: realpathSync(workspaceDirectory),
      build: buildStamp(process.argv[1] ?? ""),
    },
    MAX_BYTES,
  );
}

export function clearRuntimeWorkspace(stateDirectory: string): void {
  rmSync(resolve(stateDirectory, RECORD), { force: true });
}

/** The live runtime's served workspace, or undefined when it does not report one. */
export function runtimeWorkspace(stateDirectory: string): string | undefined {
  const value = readPrivateJson(resolve(stateDirectory, RECORD), MAX_BYTES);
  if (value === null || typeof value !== "object") return undefined;
  const directory: unknown = Reflect.get(value, "workspaceDirectory");
  return typeof directory === "string" ? directory : undefined;
}

/** The build stamp the live runtime recorded; undefined for one that predates the stamp. */
export function runtimeBuild(stateDirectory: string): string | undefined {
  const value = readPrivateJson(resolve(stateDirectory, RECORD), MAX_BYTES);
  const build: unknown =
    value !== null && typeof value === "object" ? Reflect.get(value, "build") : undefined;
  return typeof build === "string" && build !== "" ? build : undefined;
}
