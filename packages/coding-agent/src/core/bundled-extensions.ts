/**
 * The bundled core extension tier: locating, materializing, and selecting the
 * bundled extensions staged by `scripts/bundle-extensions.ts` — embedded in a
 * compiled binary, or read from `dist/` in a checkout or npm install.
 * Extracted verbatim from package-manager.ts, which re-exports the public
 * surface.
 */
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { getPackageDir, isBunBinary } from "../config.ts";
import { readSeedCatalog, type IndexEntry } from "./catalog/index.ts";
import type { PackageSource } from "./settings-manager.ts";

/**
 * The bundled core extension set. There is NO name list: the set IS the
 * bundled core tier — the 28 self-contained, npm-shaped
 * packages staged by `scripts/bundle-extensions.ts` (the 11 legacy ports plus
 * web/mcp/skills and the 14 modern packages). The tier directory is the
 * taxonomy, so the shipped set and the tier cannot drift; the bundled
 * extensions directory is scanned at resolve time (see
 * {@link bundledCorePackageSource}) and every
 * staged package loads in place, subject to the profile extension gate and
 * suppression by a user/project/CLI source that provides the same name.
 *
 * The catalog seed's `core` flag annotates the same tier set — see
 * {@link defaultCorePackages} — but it is not the bundled-set selector.
 */
export function defaultCorePackages(): readonly IndexEntry[] {
  return readSeedCatalog().extensions.filter((entry) => entry.core === true);
}

/** Directory name for the bundled core extensions inside dist or agent state. */
const BUNDLED_EXTENSIONS_DIR_NAME = "bundled-extensions";
/**
 * Embedded-asset name prefix for one bundled extension file. The relative path
 * is encoded with `__` for `/` because Bun keys embedded files by basename.
 */
const BUNDLED_EXTENSIONS_EMBED_PREFIX = "bundled-extensions__";
/**
 * Staging suffix added by scripts/build-binaries.ts so the embedded bundled
 * extension files ride the binary's `--loader=.asset:file` mapping as file
 * assets instead of code entrypoints. The materializer strips it back off.
 */
const BUNDLED_EXTENSIONS_EMBED_SUFFIX = ".asset";
/**
 * Bundled file extensions, longest first so the hash boundary match is exact.
 * `.md` covers the bundled `SKILL.md` files under `skills/`: their embedded
 * names end `SKILL.md-<hash>`, which the boundary strips back to `SKILL.md`.
 */
const BUNDLED_EXTENSIONS_EMBED_EXTENSIONS = [".json", ".ts", ".js", ".md"] as const;
/** Override for where the bundled extensions live (tests and debugging). */
const BUNDLED_EXTENSIONS_ENV = "SYPI_BUNDLED_EXTENSIONS_DIR";

interface EmbeddedBlob {
  readonly name: string;
  arrayBuffer(): Promise<ArrayBuffer>;
}

function embeddedFiles(): readonly EmbeddedBlob[] | undefined {
  if (typeof process.versions["bun"] !== "string") return undefined;
  const candidate = (globalThis as { Bun?: unknown }).Bun;
  if (candidate === null || typeof candidate !== "object") return undefined;
  const files = (candidate as { embeddedFiles?: unknown }).embeddedFiles;
  return Array.isArray(files) ? (files as readonly EmbeddedBlob[]) : undefined;
}

function bundledExtensionEmbeddedFiles(): readonly EmbeddedBlob[] | undefined {
  const files = embeddedFiles();
  return files?.filter((file) => file.name.startsWith(BUNDLED_EXTENSIONS_EMBED_PREFIX));
}

/**
 * Strip Bun's `-<hash>` content suffix from one embedded-file segment. The hash
 * is appended right after the file's own extension, so its start is found by
 * the fixed `.<ext>-` boundary rather than by guessing the hash's length or
 * charset (Bun currently emits 8 `[a-z0-9]` characters, but that is not part of
 * the decode contract).
 */
function stripBundledExtensionHash(segment: string): string {
  for (const extension of BUNDLED_EXTENSIONS_EMBED_EXTENSIONS) {
    const boundary = `${extension}-`;
    const index = segment.lastIndexOf(boundary);
    if (index !== -1) return segment.slice(0, index + extension.length);
  }
  return segment;
}

/**
 * Decode a Bun embedded-file name back to its path relative to the bundled
 * extensions directory plus its embedded content hash. Build-binaries stages
 * each bundled file as
 * `bundled-extensions__<relpath>.<ext>.asset`, and Bun exposes it as
 * `bundled-extensions__<relpath>.<ext>-<hash>.asset`: drop the `.asset`
 * staging suffix, restore `__` to the platform separator, and split the
 * content hash off the final segment (undefined when Bun appended none).
 */
function decodeBundledExtensionEmbeddedName(blobName: string): {
  readonly relativePath: string;
  readonly hash: string | undefined;
} {
  const staged = blobName.endsWith(BUNDLED_EXTENSIONS_EMBED_SUFFIX)
    ? blobName.slice(0, -BUNDLED_EXTENSIONS_EMBED_SUFFIX.length)
    : blobName;
  const segments = staged.slice(BUNDLED_EXTENSIONS_EMBED_PREFIX.length).split("__");
  const last = segments.length - 1;
  const suffixed = segments[last] ?? "";
  const stripped = stripBundledExtensionHash(suffixed);
  segments[last] = stripped;
  const hash = suffixed === stripped ? undefined : suffixed.slice(stripped.length + 1);
  return { relativePath: segments.join(sep), hash };
}

/**
 * Sidecar manifest mapping each materialized bundled extension file to its
 * embedded hash. The legacy `.kit-hashes.json` name is on-disk state shared
 * with already-materialized deployments, so it stays.
 */
const BUNDLED_EXTENSIONS_HASH_FILE = ".kit-hashes.json";

/**
 * The embedded content hashes recorded when the bundled extensions were last
 * materialized. Absent or malformed state reads as empty, which re-materializes
 * every file (this also heals directories written before the manifest existed).
 */
function readBundledExtensionHashes(destinationDir: string): Record<string, string> {
  try {
    const parsed: unknown = JSON.parse(
      readFileSync(join(destinationDir, BUNDLED_EXTENSIONS_HASH_FILE), "utf-8"),
    );
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const hashes: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value === "string") hashes[key] = value;
    }
    return hashes;
  } catch {
    return {};
  }
}

/**
 * Whether `target`'s parent directory, followed through symlinks, still lies
 * inside `realRoot`. Lexical containment misses a symlinked subdirectory
 * pointing outside the tree; the realpath check closes that redirect. A parent
 * that cannot be realpathed (it does not exist) is not contained.
 */
function hasContainedRealParent(target: string, realRoot: string): boolean {
  let realParent: string;
  try {
    realParent = realpathSync(dirname(target));
  } catch {
    return false;
  }
  return realParent === realRoot || realParent.startsWith(realRoot + sep);
}

/**
 * Materialize the embedded bundled extensions into the agent state root.
 * Extraction is atomic per file (temp file renamed over the destination), so
 * concurrent processes racing to the same file both win safely. The sidecar
 * hash manifest keys staleness: files whose embedded hash is unchanged are
 * left alone, files a newer binary embeds differently are replaced, and
 * manifest-tracked files this build no longer embeds are pruned, so a binary
 * upgrade never keeps loading the previous build's files. Returns the bundled
 * extensions directory, or undefined when this build embeds none.
 */
async function materializeBundledExtensions(agentDir: string): Promise<string | undefined> {
  const files = bundledExtensionEmbeddedFiles();
  if (files === undefined || files.length === 0) return undefined;
  const destinationDir = join(agentDir, BUNDLED_EXTENSIONS_DIR_NAME);
  mkdirSync(destinationDir, { recursive: true });
  const resolvedDestination = resolve(destinationDir);
  const realDestination = realpathSync(destinationDir);
  const previousHashes = readBundledExtensionHashes(destinationDir);
  const currentHashes: Record<string, string> = {};
  for (const blob of files) {
    const { relativePath, hash } = decodeBundledExtensionEmbeddedName(blob.name);
    const target = join(destinationDir, relativePath);
    // Embedded names are trusted build output; containment is defense-in-depth.
    if (!resolve(target).startsWith(resolvedDestination + sep)) {
      throw new Error(
        `embedded bundled extension file escapes the bundled extensions directory: ${blob.name}`,
      );
    }
    if (hash !== undefined) currentHashes[relativePath] = hash;
    if (existsSync(target) && hash !== undefined && previousHashes[relativePath] === hash) {
      continue;
    }
    mkdirSync(dirname(target), { recursive: true });
    // Re-check on the realpathed parent: a symlinked subdirectory left on disk
    // must not redirect the write outside the tree.
    if (!hasContainedRealParent(target, realDestination)) {
      throw new Error(
        `embedded bundled extension file escapes the bundled extensions directory: ${blob.name}`,
      );
    }
    const temporary = `${target}.${process.pid}.${Date.now()}.tmp`;
    try {
      writeFileSync(temporary, Buffer.from(await blob.arrayBuffer()));
      renameSync(temporary, target);
    } catch (error) {
      rmSync(temporary, { force: true });
      if (!existsSync(target)) throw error;
      // The stale file survived the failed replace (EPERM, ENOSPC): record the
      // hash of what is actually on disk, not the never-written content, so
      // the next start retries instead of treating the file as fresh.
      const previous = previousHashes[relativePath];
      if (previous === undefined) Reflect.deleteProperty(currentHashes, relativePath);
      else currentHashes[relativePath] = previous;
    }
  }
  for (const relativePath of Object.keys(previousHashes)) {
    if (currentHashes[relativePath] !== undefined) continue;
    const stale = join(destinationDir, relativePath);
    // The manifest is mutable on-disk state: never prune outside the tree,
    // lexically or through a symlinked parent.
    if (!resolve(stale).startsWith(resolvedDestination + sep)) continue;
    if (!hasContainedRealParent(stale, realDestination)) continue;
    rmSync(stale, { force: true });
  }
  writeFileSync(join(destinationDir, BUNDLED_EXTENSIONS_HASH_FILE), JSON.stringify(currentHashes));
  return existsSync(join(destinationDir, "package.json")) ? destinationDir : undefined;
}

/**
 * Locate the bundled core extensions for this deployment. A compiled binary
 * materializes its embedded copy; a checkout or npm install reads the copy the
 * package build places under `dist/`.
 */
export async function resolveBundledCoreDir(agentDir: string): Promise<string | undefined> {
  const envDir = process.env[BUNDLED_EXTENSIONS_ENV];
  if (envDir) {
    const resolved = resolve(envDir);
    return existsSync(join(resolved, "package.json")) ? resolved : undefined;
  }
  if (isBunBinary) {
    return materializeBundledExtensions(agentDir);
  }
  const packageDir = getPackageDir();
  for (const candidate of [
    join(packageDir, "dist", BUNDLED_EXTENSIONS_DIR_NAME),
    join(packageDir, BUNDLED_EXTENSIONS_DIR_NAME),
  ]) {
    if (existsSync(join(candidate, "package.json"))) return candidate;
  }
  return undefined;
}

/**
 * Packages staged with the bundled extensions that are deliberately NOT in the default
 * bundled set. Both stay installable/opt-in through the package workspace;
 * neither shipped in the legacy binary bundle either.
 *
 * - `sypi-editor` overrides the package-owned composer (composer-editor) with
 *   a boxed variant that drops the composer's status header and key legend;
 *   the package owns that surface, so the restyle stays an opt-in.
 * - `sypi-budget` surfaces cache-accounting receipts (announce) and
 *   fingerprint-change warnings during request flow; its notify banners
 *   disrupt the core streamed-transcript surface, so it stays an opt-in until
 *   that interaction is resolved.
 */
export const BUNDLED_OPT_IN_EXCLUDED = new Set(["sypi-editor", "sypi-budget"]);

/**
 * A package source selecting the bundled core extensions staged in the
 * bundled extensions directory, or undefined when it is empty. The bundled
 * set IS the core/
 * tier: every package directory with a declared extension entry is part of
 * it — except the documented composer-override opt-in (see
 * {@link BUNDLED_OPT_IN_EXCLUDED}) — and the entry is the package manifest's
 * own first `sypi.extensions` declaration (an `index.ts`, an `index.js`, or
 * a nested runtime entry). Object form so the filter machinery selects the
 * core set only.
 */
export function bundledCorePackageSource(bundledDir: string): PackageSource | undefined {
  const entries = bundledCoreEntries(bundledDir);
  if (entries.length === 0) return undefined;
  return { source: bundledDir, extensions: entries };
}

/**
 * The declared extension entries of every package in a bundled extensions
 * directory: every entry a package's own manifest declares, not just its
 * first — a package that ships more than one runtime entry point (e.g. a
 * compiled `index.js` alongside a nested `tasks/index.js`) needs all of them
 * loaded, or the commands the later entries register never reach the
 * runtime. Sorted for deterministic selection.
 */
export function bundledCoreEntries(bundledDir: string): string[] {
  return readdirSync(bundledDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !BUNDLED_OPT_IN_EXCLUDED.has(entry.name))
    .flatMap((entry) => {
      const name = entry.name;
      try {
        const manifest = JSON.parse(
          readFileSync(join(bundledDir, name, "package.json"), "utf8"),
        ) as { sypi?: { extensions?: unknown } };
        const extensions = manifest.sypi?.extensions;
        if (!Array.isArray(extensions)) return [];
        return extensions
          .filter((candidate): candidate is string => typeof candidate === "string")
          .map((declared) => `${name}/${declared}`)
          .filter((entryPath) => existsSync(join(bundledDir, entryPath)));
      } catch {
        return [];
      }
    })
    .toSorted();
}

/**
 * The bundled core package sources for a deployment. Never npm-installed:
 * they are local sources resolved in place from the bundled extensions directory.
 */
export async function resolveBundledCorePackageSources(agentDir: string): Promise<PackageSource[]> {
  const dir = await resolveBundledCoreDir(agentDir);
  const source = dir === undefined ? undefined : bundledCorePackageSource(dir);
  return source === undefined ? [] : [source];
}
