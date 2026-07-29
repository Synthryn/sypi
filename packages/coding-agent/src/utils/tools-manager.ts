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
import { spawnSync } from "child_process";
import { existsSync } from "fs";
import { arch, platform } from "os";
import { dirname, join } from "path";
import { fileURLToPath } from "url";
import { getBinDir } from "../config.ts";
import { extractEmbeddedTool } from "./embedded-tools.ts";

export type ManagedTool = "fd" | "rg";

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
const resolved = new Map<ManagedTool, string | null>();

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
		return false;
	}
}

function resolve(tool: ManagedTool): string | null {
	const config = TOOLS[tool];

	for (const systemBinaryName of config.systemBinaryNames) {
		if (commandExists(systemBinaryName)) return systemBinaryName;
	}

	if (!vendoringSupported()) return null;
	const fileName = binaryFileName(config);
	for (const dir of [getVendoredBinDir(), getBinDir()]) {
		const candidate = join(dir, fileName);
		if (existsSync(candidate)) return candidate;
	}
	return null;
}

/** Resolved path or command name for `tool`, or null when no layer has it. */
export function getToolPath(tool: ManagedTool): string | null {
	const cached = resolved.get(tool);
	if (cached !== undefined) return cached;
	const path = resolve(tool);
	resolved.set(tool, path);
	return path;
}

/**
 * Same resolution as {@link getToolPath}, plus the one step that cannot be
 * synchronous: unpacking the copy embedded in a compiled executable. Returns
 * undefined when the tool is unavailable — callers degrade, they do not fail.
 */
export async function ensureTool(tool: ManagedTool, silent: boolean = false): Promise<string | undefined> {
	const existing = getToolPath(tool);
	if (existing) return existing;

	const config = TOOLS[tool];
	if (vendoringSupported()) {
		try {
			const extracted = await extractEmbeddedTool(config.binaryName, getBinDir());
			if (extracted) {
				resolved.set(tool, extracted);
				return extracted;
			}
		} catch (e) {
			if (!silent && !warned.has(tool)) {
				warned.add(tool);
				console.log(chalk.yellow(`Could not unpack ${config.label}: ${e instanceof Error ? e.message : e}`));
			}
			return undefined;
		}
	}

	if (!silent && !warned.has(tool)) {
		warned.add(tool);
		const remedy =
			platform() === "android"
				? `install it with: pkg install ${config.termuxPackage}`
				: "searches use the slower built-in fallback";
		console.log(chalk.dim(`${config.label} not found - ${remedy}`));
	}
	return undefined;
}
