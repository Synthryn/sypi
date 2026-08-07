import { chmodSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

const CONFIG_DIR_NAME = ".sypi";
const ENV_AGENT_DIR = "SYPI_CODING_AGENT_DIR";
const ENV_SERVER_DIR = "SYPI_SERVER_DIR";

/**
 * Detect if we're running as a Bun compiled binary.
 * Bun binaries have import.meta.url containing "$bunfs", "~BUN", or "%7EBUN" (Bun's virtual filesystem path)
 */
export const isBunBinary =
  import.meta.url.includes("$bunfs") ||
  import.meta.url.includes("~BUN") ||
  import.meta.url.includes("%7EBUN");

interface PackageJson {
  version?: string;
}

function getPackageJsonPath(): string {
  let dir = import.meta.dirname;
  while (dir !== dirname(dir)) {
    const packageJsonPath = join(dir, "package.json");
    if (existsSync(packageJsonPath)) {
      return packageJsonPath;
    }
    dir = dirname(dir);
  }
  return join(import.meta.dirname, "package.json");
}

let pkg: PackageJson = {};
try {
  pkg = JSON.parse(readFileSync(getPackageJsonPath(), "utf-8")) as PackageJson;
} catch (e: unknown) {
  const err = e as NodeJS.ErrnoException;
  if (err.code !== "ENOENT") throw e;
}

export const VERSION: string = pkg.version || "0.0.0";

/**
 * The IPC socket carries no credential: reaching it is the authorization, so
 * this directory's 0700 mode is what keeps other users out. `mkdirSync` only
 * applies a mode when it creates the directory, so an already-present one (a
 * reused `SYPI_SERVER_DIR`, or one predating this mode) is tightened here.
 */
function ensureOwnerOnlyDir(directory: string): string {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  if (process.platform !== "win32") chmodSync(directory, 0o700);
  return directory;
}

export function getServerDir(): string {
  const envDir = process.env[ENV_SERVER_DIR];
  if (envDir) return ensureOwnerOnlyDir(envDir);

  const agentDir = process.env[ENV_AGENT_DIR] || join(homedir(), CONFIG_DIR_NAME);
  return ensureOwnerOnlyDir(join(agentDir, "server"));
}

export function getMachinePath(): string {
  return join(getServerDir(), "machine.json");
}

export function getInstancesPath(): string {
  return join(getServerDir(), "instances.json");
}

export function getSocketPath(): string {
  return join(getServerDir(), "server.sock");
}
