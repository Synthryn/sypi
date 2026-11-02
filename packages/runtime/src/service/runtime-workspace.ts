import { realpathSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import { readPrivateJson, writePrivateJsonAtomic } from "../storage/private-files.ts";

// One state directory serves one live runtime, and that runtime serves one workspace. The
// record lets a launcher refuse to attach a session for another workspace to it.
const RECORD = "runtime-workspace.json";
const MAX_BYTES = 8192;

export function recordRuntimeWorkspace(stateDirectory: string, workspaceDirectory: string): void {
  writePrivateJsonAtomic(
    resolve(stateDirectory, RECORD),
    { workspaceDirectory: realpathSync(workspaceDirectory) },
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
