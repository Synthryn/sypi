/**
 * Reads the first-party clients installed on this machine. These are the only
 * authoritative answers to "what does the real client send today" — everything
 * else in this directory is a record of an observation someone made once.
 *
 * Every probe is best-effort by design: an absent client is the normal case and
 * returns undefined rather than throwing, so a check on a bare machine still
 * produces a full report instead of a stack trace.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { join } from "node:path";

const SEMVER = /\b(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)\b/u;
const PROBE_TIMEOUT_MS = 3000;

/** Run `<command> <args>` and pull a version out of its output. */
export function commandVersion(
  command: string,
  args: readonly string[] = ["--version"],
): string | undefined {
  try {
    const output = execFileSync(command, [...args], {
      encoding: "utf8",
      timeout: PROBE_TIMEOUT_MS,
      stdio: ["ignore", "pipe", "ignore"],
    });
    return SEMVER.exec(output)?.[1];
  } catch {
    return undefined;
  }
}

/** Version of an installed npm-published client, read from its own manifest. */
export function packageVersion(packageName: string): string | undefined {
  try {
    const manifestPath = createRequire(import.meta.url).resolve(`${packageName}/package.json`);
    const parsed: unknown = JSON.parse(readFileSync(manifestPath, "utf8"));
    if (typeof parsed !== "object" || parsed === null) return undefined;
    const version = (parsed as Record<string, unknown>)["version"];
    return typeof version === "string" && version !== "" ? version : undefined;
  } catch {
    return undefined;
  }
}

/** Version recorded in a manifest sitting in an installed client's own home. */
export function manifestVersion(directory: string): string | undefined {
  const manifestPath = join(directory, "package.json");
  if (!existsSync(manifestPath)) return undefined;
  try {
    const parsed: unknown = JSON.parse(readFileSync(manifestPath, "utf8"));
    if (typeof parsed !== "object" || parsed === null) return undefined;
    const version = (parsed as Record<string, unknown>)["version"];
    return typeof version === "string" && version !== "" ? version : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Pull a literal out of a source file. Used for identities that live in the
 * inherited core, whose module-private constants cannot be imported. A pattern
 * that stops matching is itself worth knowing about, so the caller reports it.
 */
export function sourceLiteral(path: string, pattern: RegExp): string | undefined {
  try {
    return pattern.exec(readFileSync(path, "utf8"))?.[1];
  } catch {
    return undefined;
  }
}

/** The official Kimi Code CLI's home, honouring the same override the login does. */
export function kimiCodeHome(env: NodeJS.ProcessEnv = process.env): string {
  const override = env["KIMI_CODE_HOME"]?.trim();
  return override !== undefined && override !== "" ? override : join(homedir(), ".kimi-code");
}

/** Installed Kimi Code CLI version: its own home first, then the binary on PATH. */
export function kimiInstalledVersion(env: NodeJS.ProcessEnv = process.env): string | undefined {
  return manifestVersion(kimiCodeHome(env)) ?? commandVersion("kimi-code");
}

/** Installed Gemini CLI version: the published package first, then PATH. */
export function geminiInstalledVersion(): string | undefined {
  return packageVersion("@google/gemini-cli") ?? commandVersion("gemini");
}
