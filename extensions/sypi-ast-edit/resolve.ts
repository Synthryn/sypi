/**
 * sypi-ast-edit/resolve — finds the ast-grep binary the ast_edit tool drives.
 * A structural matcher is not worth recreating, so the binary is vendored and
 * embedded rather than expected on the user's machine. Three layers, in order:
 * a binary on PATH (a developer's own install always wins), the vendored copy
 * a checkout carries, and the copy embedded in the compiled executable,
 * unpacked once into sypi's state. No layer reaches a network — acquisition
 * happens at build time against the pinned, checksummed assets recorded in
 * packages/coding-agent/vendor/manifest.json.
 */
import { chmodSync, lstatSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { arch, platform } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { stateDir } from "../../core/paths.ts";

const BINARY = "ast-grep";

/** The slice of Bun's global this module reads, so no runtime type is imported. */
export interface EmbeddedBlob {
  readonly name: string;
  arrayBuffer(): Promise<ArrayBuffer>;
}

/** Every boundary the resolver touches, injectable so tests stay hermetic. */
export interface ResolveAstGrepDeps {
  /** Source of PATH and PATHEXT; defaults to the process environment. */
  env?: Record<string, string | undefined>;
  /** Where a checkout's vendored copy sits; defaults to the repo vendor tree. */
  vendorDir?: string;
  /** Where an embedded copy is unpacked to and found again on a later run. */
  binDir?: string;
  /** Blobs a compiled executable carries; defaults to Bun's global. */
  embedded?: readonly EmbeddedBlob[];
}

function binaryFileName(): string {
  return BINARY + (platform() === "win32" ? ".exe" : "");
}

/** Accept only a private, non-empty executable file; never trust links or aliases. */
function isUsableBinary(path: string): boolean {
  try {
    const info = lstatSync(path);
    if (!info.isFile() || info.nlink !== 1 || info.size === 0) return false;
    return platform() === "win32" || (info.mode & 0o111) !== 0;
  } catch {
    return false;
  }
}

/**
 * Scan PATH for `ast-grep` by file existence. The deprecated `sg` alias is
 * deliberately not probed: on Linux `sg` is commonly shadow-utils' setgroups
 * shim, and resolving to it would run the wrong program and mask the embedded
 * copy. Every ast-grep distribution installs an `ast-grep` executable.
 */
function pathLookup(env: Record<string, string | undefined>): string | undefined {
  const suffixes = platform() === "win32" ? (env["PATHEXT"] ?? ".EXE;.CMD;.BAT").split(";") : [""];
  for (const dir of (env["PATH"] ?? "").split(delimiter)) {
    if (dir === "") continue;
    for (const suffix of suffixes) {
      const candidate = join(dir, BINARY + suffix);
      if (isUsableBinary(candidate)) return candidate;
    }
  }
  return undefined;
}

/** Vendor tree a checkout reads, keyed by the same target names a release uses. */
function defaultVendorDir(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  return join(
    here,
    "..",
    "..",
    "packages",
    "coding-agent",
    "vendor",
    "bin",
    `${platform()}-${arch()}`,
  );
}

function embeddedFiles(): readonly EmbeddedBlob[] | undefined {
  if (typeof process.versions["bun"] !== "string") return undefined;
  const candidate = (globalThis as { Bun?: unknown }).Bun;
  if (candidate === null || typeof candidate !== "object") return undefined;
  const files = (candidate as { embeddedFiles?: unknown }).embeddedFiles;
  return Array.isArray(files) ? (files as readonly EmbeddedBlob[]) : undefined;
}

/**
 * Write the embedded copy into `binDir` and return its path. Extraction is
 * write-once and atomic — a unique temp file renamed over the destination — so
 * two processes starting together can both win the race without either seeing
 * a half-written binary.
 */
async function extractEmbedded(
  files: readonly EmbeddedBlob[],
  binDir: string,
): Promise<string | undefined> {
  const prefix = `${BINARY}-${platform()}-${arch()}-`;
  const blob = files.find((file) => file.name.startsWith(prefix));
  if (blob === undefined) return undefined;

  const destination = join(binDir, binaryFileName());
  if (isUsableBinary(destination)) return destination;
  mkdirSync(binDir, { recursive: true });
  const temporary = `${destination}.${process.pid}.${Date.now()}.tmp`;
  try {
    const bytes = Buffer.from(await blob.arrayBuffer());
    if (bytes.length === 0) return undefined;
    writeFileSync(temporary, bytes);
    if (platform() !== "win32") chmodSync(temporary, 0o755);
    renameSync(temporary, destination);
  } catch (error) {
    rmSync(temporary, { force: true });
    if (isUsableBinary(destination)) return destination;
    throw error;
  }
  return isUsableBinary(destination) ? destination : undefined;
}

/** Resolved path to an ast-grep binary, or undefined when no layer has one. */
export async function resolveAstGrep(deps: ResolveAstGrepDeps = {}): Promise<string | undefined> {
  const onPath = pathLookup(deps.env ?? process.env);
  if (onPath !== undefined) return onPath;

  const vendored = join(deps.vendorDir ?? defaultVendorDir(), binaryFileName());
  if (isUsableBinary(vendored)) return vendored;

  const binDir = deps.binDir ?? stateDir("bin");
  const unpacked = join(binDir, binaryFileName());
  if (isUsableBinary(unpacked)) return unpacked;

  const files = deps.embedded ?? embeddedFiles();
  if (files === undefined) return undefined;
  return extractEmbedded(files, binDir);
}
