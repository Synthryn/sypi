/**
 * Extension display summaries for registry surfaces: name and description
 * come from each extension's package.json manifest (package-directory fallback), plus
 * the source spec. Inline factory extensions have no manifest directory, so
 * the registration path stands in as the name.
 */
import { readFileSync, statSync } from "node:fs";
import { basename, dirname, extname, join } from "node:path";
import type { Extension } from "./types.ts";

/** Display summary of one loaded extension for registry surfaces. */
export interface ExtensionSummary {
  path: string;
  name: string;
  description: string;
  source: string;
}

interface ExtensionManifestSummary {
  packageRoot: string;
  manifest: Record<string, unknown>;
}

function readExtensionManifest(
  directory: string,
  cache: Map<string, ExtensionManifestSummary | null>,
): ExtensionManifestSummary | undefined {
  const cached = cache.get(directory);
  if (cached !== undefined) return cached ?? undefined;

  let summary: ExtensionManifestSummary | null = null;
  try {
    const parsed: unknown = JSON.parse(readFileSync(join(directory, "package.json"), "utf-8"));
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      summary = { packageRoot: directory, manifest: parsed as Record<string, unknown> };
    }
  } catch {
    // Nested entries inherit the nearest readable package manifest.
  }
  cache.set(directory, summary);
  return summary ?? undefined;
}

/** Summaries for registry surfaces: name and description come from the
 *  package.json manifest, with the source spec kept secondary. */
export function buildExtensionSummaries(extensions: readonly Extension[]): ExtensionSummary[] {
  const manifestCache = new Map<string, ExtensionManifestSummary | null>();
  return extensions.map((ext) => {
    const source = ext.sourceInfo?.source ?? "";
    const isInline = ext.resolvedPath.startsWith("<inline:");
    let packageRoot: string | undefined;
    let manifest: Record<string, unknown> | undefined;
    if (!isInline) {
      let resolvedIsDirectory = false;
      try {
        resolvedIsDirectory = statSync(ext.resolvedPath).isDirectory();
      } catch {
        // A removed or virtual path can still be listed; its display fallback
        // is derived without requiring the filesystem entry to remain.
      }
      let directory = resolvedIsDirectory ? ext.resolvedPath : dirname(ext.resolvedPath);
      const maxDepth = resolvedIsDirectory ? 1 : 3;
      for (let depth = 0; depth < maxDepth; depth += 1) {
        const summary = readExtensionManifest(directory, manifestCache);
        if (summary !== undefined) {
          packageRoot = summary.packageRoot;
          manifest = summary.manifest;
          break;
        }
        const parent = dirname(directory);
        if (parent === directory) break;
        directory = parent;
      }
    }
    const fallbackDirectory =
      extname(basename(ext.resolvedPath)) === "" ? ext.resolvedPath : dirname(ext.resolvedPath);
    const fallbackName = isInline ? ext.path : basename(packageRoot ?? fallbackDirectory);
    if (isInline) {
      return { path: ext.path, name: fallbackName, description: "", source };
    }
    let name = fallbackName;
    let description = "";
    if (typeof manifest?.name === "string" && manifest.name !== "") name = manifest.name;
    if (typeof manifest?.description === "string") description = manifest.description;
    return { path: ext.path, name, description, source };
  });
}
