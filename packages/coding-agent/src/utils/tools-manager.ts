/**
 * Resolves the search binaries the find and grep tools drive.
 *
 * Three layers, in order: a binary already on the user's PATH, a vendored copy
 * shipped beside the install or unpacked from the compiled executable, and —
 * when neither exists — nothing, which is not an error. The callers fall back
 * to a pure-JS search rather than failing, so no layer here reaches a network:
 * acquisition happens once at build time (`scripts/fetch-vendor-binaries.ts`)
 * against pinned, checksummed release assets, never at runtime and never
 * during a test.
 */
import chalk from "chalk";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { arch, platform } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { getBinDir } from "../config.ts";
import { extractEmbeddedTool } from "./embedded-tools.ts";
import { fallbackNotice } from "./fallback-notice.ts";

export type ManagedTool = "fd" | "rg";

/** Layer that answered a real search-tool request. */
export type ToolResolutionLayer = "system" | "vendored" | "managed" | "embedded" | "pure-js";

/** Settled search-tool choice for diagnostics. Reading reports never probes or extracts. */
export interface ToolResolutionReport {
  readonly tool: ManagedTool;
  readonly layer: ToolResolutionLayer;
}

interface ToolConfig {
  /** How the tool is named to a human. */
  readonly label: string;
  readonly binaryName: string;
  /** Command names to try on PATH; distributions rename fd to avoid a clash. */
  readonly systemBinaryNames: readonly string[];
  readonly termuxPackage: string;
}

const TOOLS: Record<ManagedTool, ToolConfig> = {
  fd: { label: "fd", binaryName: "fd", systemBinaryNames: ["fd", "fdfind"], termuxPackage: "fd" },
  rg: { label: "ripgrep", binaryName: "rg", systemBinaryNames: ["rg"], termuxPackage: "ripgrep" },
};

/** Targets already warned about, so a hint is printed once per process. */
const warned = new Set<ManagedTool>();

/**
 * Probing PATH costs a process spawn per candidate name, and both tools are
 * resolved on every find and grep call. The answer cannot change usefully
 * within one session, so it is settled once.
 */
type ToolResolution = {
  readonly path: string | null;
  readonly layer: ToolResolutionLayer;
};

const resolved = new Map<ManagedTool, ToolResolution>();

function recordResolution(tool: ManagedTool, resolution: ToolResolution): ToolResolution {
  resolved.set(tool, resolution);
  return resolution;
}

function binaryFileName(config: ToolConfig): string {
  return config.binaryName + (platform() === "win32" ? ".exe" : "");
}

/**
 * Where a vendored binary sits in a checkout or an installed package. Both
 * layouts put this module two directories below the package root, so the same
 * relative walk resolves `src/utils/` and `dist/utils/`.
 */
export function getVendoredBinDir(): string {
  const packageRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
  return join(packageRoot, "vendor", "bin", `${platform()}-${arch()}`);
}

/**
 * Android runs Bionic, so a Linux release binary built against glibc or musl
 * cannot load there whatever we ship. Only PATH counts on that platform.
 */
function vendoringSupported(): boolean {
  return platform() !== "android";
}

function commandExists(cmd: string): boolean {
  try {
    const result = spawnSync(cmd, ["--version"], { stdio: "pipe" });
    return result.error === undefined || result.error === null;
  } catch {
    // Safe-silent: this probe only chooses a later loud pure-JS fallback.
    return false;
  }
}

function resolve(tool: ManagedTool): ToolResolution {
  const config = TOOLS[tool];

  for (const systemBinaryName of config.systemBinaryNames) {
    if (commandExists(systemBinaryName)) return { path: systemBinaryName, layer: "system" };
  }

  if (!vendoringSupported()) return { path: null, layer: "pure-js" };
  const fileName = binaryFileName(config);
  const vendored = join(getVendoredBinDir(), fileName);
  if (existsSync(vendored)) return { path: vendored, layer: "vendored" };
  const managed = join(getBinDir(), fileName);
  if (existsSync(managed)) return { path: managed, layer: "managed" };
  return { path: null, layer: "pure-js" };
}

/** Resolved path or command name for `tool`, or null when no layer has it. */
export function getToolPath(tool: ManagedTool): string | null {
  const cached = resolved.get(tool);
  if (cached !== undefined) return cached.path;
  return recordResolution(tool, resolve(tool)).path;
}

/** Actual choices already made in this process, in stable tool order. */
export function toolResolutionReports(): readonly ToolResolutionReport[] {
  return (Object.keys(TOOLS) as ManagedTool[]).flatMap((tool) => {
    const resolution = resolved.get(tool);
    return resolution === undefined ? [] : [{ tool, layer: resolution.layer }];
  });
}

/** Forget cached tool choices after an explicit runtime environment change. */
export function resetToolResolutions(): void {
  resolved.clear();
  warned.clear();
}

/**
 * Same resolution as {@link getToolPath}, plus the one step that cannot be
 * synchronous: unpacking the copy embedded in a compiled executable. Returns
 * undefined when the tool is unavailable — callers degrade, they do not fail.
 */
export async function ensureTool(
  tool: ManagedTool,
  silent: boolean = false,
): Promise<string | undefined> {
  const existing = getToolPath(tool);
  if (existing) return existing;

  const config = TOOLS[tool];
  if (vendoringSupported()) {
    try {
      const extracted = await extractEmbeddedTool(config.binaryName, getBinDir());
      if (extracted) {
        recordResolution(tool, { path: extracted, layer: "embedded" });
        return extracted;
      }
    } catch (e) {
      recordResolution(tool, { path: null, layer: "pure-js" });
      if (!warned.has(tool)) {
        warned.add(tool);
        if (!silent) {
          const cause = e instanceof Error ? e.message : String(e);
          process.stderr.write(
            `${chalk.yellow(
              fallbackNotice(
                `${config.label} binary`,
                "searches use the slower built-in implementation",
                `embedded copy could not be unpacked (${cause}); install ${config.termuxPackage}`,
              ),
            )}\n`,
          );
        }
      }
      return undefined;
    }
  }
  recordResolution(tool, { path: null, layer: "pure-js" });

  if (!warned.has(tool)) {
    warned.add(tool);
    if (!silent) {
      const remedy =
        platform() === "android"
          ? `install it with: pkg install ${config.termuxPackage}`
          : `install ${config.label} to restore native search speed`;
      process.stderr.write(
        `${chalk.dim(
          fallbackNotice(
            `${config.label} binary`,
            "searches use the slower built-in implementation",
            remedy,
          ),
        )}\n`,
      );
    }
  }
  return undefined;
}
