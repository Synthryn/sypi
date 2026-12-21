import { execFileSync } from "node:child_process";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { version } from "../../../../packages/runtime/src/package-version.ts";

// scripts/build.mjs replaces this with the commit a build was made from, or "" in a release build.
declare const SYPI_DEV_SHA: string | undefined;

/** The commit of a checkout run from source. */
function sourceSha(): string {
  try {
    return execFileSync("git", ["rev-parse", "--short", "HEAD"], {
      cwd: dirname(fileURLToPath(import.meta.url)),
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return "unknown";
  }
}

/** What `sypi --version` prints: `<version>`, plus `(dev <short-sha>)` unless this is a release build. */
export function versionLine(): string {
  const sha = typeof SYPI_DEV_SHA === "string" ? SYPI_DEV_SHA : sourceSha();
  return sha === "" ? version() : `${version()} (dev ${sha})`;
}
