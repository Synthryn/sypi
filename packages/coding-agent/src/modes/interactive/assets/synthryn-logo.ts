/**
 * Loads the Synthryn gem mark for terminal image rendering. The mark ships in
 * two layouts: alongside the package (dev/`dist`, and the `assets/` directory
 * a compiled binary is distributed with) and embedded inside the compiled
 * binary under a stable staged name (`scripts/build-binaries.ts`). Bundled
 * reads are synchronous so render paths never await; the embedded copy only
 * covers a relocated standalone binary, so it is preloaded by startup hosts.
 */
import { existsSync, readFileSync } from "node:fs";
import { getBundledInteractiveAssetPath } from "../../../config.ts";

const LOGO_FILENAME = "synthryn-logo.png";

/** Compiled binaries embed the mark under this staged name (scripts/build-binaries.ts). */
const EMBEDDED_PREFIX = "startup-synthryn-logo-png";

export interface SynthrynLogoImage {
  readonly base64: string;
  readonly mimeType: "image/png";
}

/** The slice of Bun's global this module needs, so no runtime type is imported. */
interface EmbeddedBlob {
  readonly name: string;
  arrayBuffer(): Promise<ArrayBuffer>;
}

let cached: SynthrynLogoImage | undefined;

function remember(bytes: Uint8Array): SynthrynLogoImage {
  cached = { base64: Buffer.from(bytes).toString("base64"), mimeType: "image/png" };
  return cached;
}

/** Read the mark from the package layout: source, `dist/`, or next to a compiled binary. */
function readBundled(): SynthrynLogoImage | undefined {
  try {
    const path = getBundledInteractiveAssetPath(LOGO_FILENAME);
    if (!existsSync(path)) return undefined;
    return remember(readFileSync(path));
  } catch {
    return undefined;
  }
}

/**
 * Make the mark available before a startup surface's first render. Prefers the
 * on-disk copy; a compiled binary without its `assets/` directory falls back
 * to the embedded blob. Idempotent and never rejects.
 */
export async function preloadSynthrynLogo(): Promise<SynthrynLogoImage | undefined> {
  if (cached !== undefined) return cached;
  const bundled = readBundled();
  if (bundled !== undefined) return bundled;
  const candidate = (globalThis as { Bun?: { embeddedFiles?: readonly EmbeddedBlob[] } }).Bun;
  const blob = candidate?.embeddedFiles?.find((file) =>
    file.name.startsWith(`${EMBEDDED_PREFIX}-`),
  );
  if (blob === undefined) return undefined;
  try {
    return remember(new Uint8Array(await blob.arrayBuffer()));
  } catch {
    return undefined;
  }
}

/** Synchronous access for render paths; undefined when the mark is not on disk yet. */
export function getSynthrynLogoPng(): SynthrynLogoImage | undefined {
  if (cached !== undefined) return cached;
  return readBundled();
}
