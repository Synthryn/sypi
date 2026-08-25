/**
 * Recovers the search binaries that `bun build --compile` embedded in the
 * single-file executable. Bun exposes every non-JS file passed to the compile
 * step as a blob on `Bun.embeddedFiles`, named `<basename>-<hash>` — the hash
 * is why the lookup is a prefix match rather than an equality test.
 *
 * Extraction is write-once and atomic: a unique temp file is renamed over the
 * destination, so two processes starting at the same moment can both win the
 * race without either observing a half-written binary.
 */
import { chmodSync, existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { arch, platform } from "node:os";
import { join } from "node:path";

/** The slice of Bun's global this module needs, so no runtime type is imported. */
interface EmbeddedBlob {
  readonly name: string;
  arrayBuffer(): Promise<ArrayBuffer>;
}

interface BunGlobal {
  readonly embeddedFiles: readonly EmbeddedBlob[];
}

function bunGlobal(): BunGlobal | undefined {
  if (typeof process.versions["bun"] !== "string") return undefined;
  const candidate = (globalThis as { Bun?: unknown }).Bun;
  if (candidate === null || typeof candidate !== "object") return undefined;
  const files = (candidate as { embeddedFiles?: unknown }).embeddedFiles;
  if (!Array.isArray(files)) return undefined;
  return { embeddedFiles: files as readonly EmbeddedBlob[] };
}

/** The embedded asset name a target's binary carries, before Bun's hash suffix. */
export function embeddedAssetName(binaryName: string): string {
  return `${binaryName}-${platform()}-${arch()}`;
}

/**
 * Write the embedded copy of `binaryName` into `destinationDir` and return its
 * path, or undefined when this build embeds nothing (a plain Node run, or a
 * target whose binaries were not vendored at compile time).
 */
export async function extractEmbeddedTool(
  binaryName: string,
  destinationDir: string,
): Promise<string | undefined> {
  const bun = bunGlobal();
  if (bun === undefined) return undefined;

  const prefix = `${embeddedAssetName(binaryName)}-`;
  const blob = bun.embeddedFiles.find((file) => file.name.startsWith(prefix));
  if (blob === undefined) return undefined;

  const extension = platform() === "win32" ? ".exe" : "";
  const destination = join(destinationDir, binaryName + extension);
  if (existsSync(destination)) return destination;

  mkdirSync(destinationDir, { recursive: true });
  const temporary = `${destination}.${process.pid}.${Date.now()}.tmp`;
  try {
    writeFileSync(temporary, Buffer.from(await blob.arrayBuffer()));
    if (platform() !== "win32") chmodSync(temporary, 0o755);
    renameSync(temporary, destination);
  } catch (e) {
    rmSync(temporary, { force: true });
    // A concurrent start may have completed the same rename first, which is
    // a success for this caller even though its own write failed.
    if (existsSync(destination)) return destination;
    throw e;
  }
  return destination;
}
