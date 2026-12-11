import { createHash } from "node:crypto";
import { realpathSync, rmSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { networkProxySetting } from "../network-proxy.ts";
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

const PROXY_VARIABLES = [
  "https_proxy",
  "HTTPS_PROXY",
  "http_proxy",
  "HTTP_PROXY",
  "no_proxy",
  "NO_PROXY",
] as const;

/**
 * Identifies the proxy choice a runtime sends through: the `network.proxy` setting and the proxy
 * variables of its environment, which it keeps for its whole life. Hashed, so a proxy's
 * credentials are never written down.
 */
export function networkStamp(setting: string, env: Readonly<NodeJS.ProcessEnv>): string {
  const values = [setting, ...PROXY_VARIABLES.map((name) => env[name] ?? "")];
  return createHash("sha256").update(JSON.stringify(values)).digest("hex");
}

export function recordRuntimeWorkspace(stateDirectory: string, workspaceDirectory: string): void {
  writePrivateJsonAtomic(
    resolve(stateDirectory, RECORD),
    {
      workspaceDirectory: realpathSync(workspaceDirectory),
      build: buildStamp(process.argv[1] ?? ""),
      network: networkStamp(networkProxySetting(), process.env),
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
export const runtimeBuild = (stateDirectory: string) => recorded(stateDirectory, "build");

/** The network stamp the live runtime recorded; undefined for one that predates the stamp. */
export const runtimeNetwork = (stateDirectory: string) => recorded(stateDirectory, "network");

function recorded(stateDirectory: string, key: string): string | undefined {
  const value = readPrivateJson(resolve(stateDirectory, RECORD), MAX_BYTES);
  const field: unknown =
    value !== null && typeof value === "object" ? Reflect.get(value, key) : undefined;
  return typeof field === "string" && field !== "" ? field : undefined;
}
