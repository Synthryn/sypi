import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

/** The platforms TypeScript 7 publishes a native compiler for that the plugin supports. */
export const TSC_PLATFORMS = ["darwin-arm64", "darwin-x64", "linux-arm64", "linux-x64"] as const;
export type TscPlatform = (typeof TSC_PLATFORMS)[number];

export const TSC_MISSING =
  "TypeScript is not downloaded yet. Run /diagnostics, press Download TypeScript, then try again.";

let downloadFolder: string | undefined;

/** Sets the per-user folder that holds the downloaded compiler (`<folder>/lib/tsc`). */
export function setTypescriptFolder(folder: string | undefined): void {
  downloadFolder = folder;
}

export function currentTscPlatform(): TscPlatform | undefined {
  const platform = `${process.platform}-${process.arch}`;
  return (TSC_PLATFORMS as readonly string[]).includes(platform)
    ? (platform as TscPlatform)
    : undefined;
}

/**
 * The native TypeScript 7 compiler for this machine: the downloaded copy first, then the
 * `typescript` dev dependency's platform package (present in checkouts and tests, never in the
 * shipped artifact). Undefined when neither exists or the platform is unsupported.
 */
export function tscExecutable(): string | undefined {
  const platform = currentTscPlatform();
  if (!platform) return undefined;
  if (downloadFolder) {
    const downloaded = join(downloadFolder, "lib", "tsc");
    if (existsSync(downloaded)) return downloaded;
  }
  try {
    const require = createRequire(import.meta.url);
    const typescript = dirname(require.resolve("typescript/package.json"));
    const pkg = require.resolve(`@typescript/typescript-${platform}/package.json`, {
      paths: [typescript],
    });
    const installed = join(dirname(pkg), "lib", "tsc");
    return existsSync(installed) ? installed : undefined;
  } catch {
    return undefined;
  }
}

/** The per-user folder set at activation. */
export const typescriptFolder = (): string | undefined => downloadFolder;

/** The version of the copy in the download folder (written when it was installed); undefined when none is there. */
export function downloadedTscVersion(): string | undefined {
  if (!downloadFolder || !existsSync(join(downloadFolder, "lib", "tsc"))) return undefined;
  try {
    return readFileSync(join(downloadFolder, "version"), "utf8").trim() || "unknown";
  } catch {
    return "unknown";
  }
}
