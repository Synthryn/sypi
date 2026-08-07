/**
 * Extension display summaries for registry surfaces: name and description
 * come from each extension's package.json manifest (basename fallback), plus
 * the source spec. Inline factory extensions have no manifest directory, so
 * the registration path stands in as the name.
 */
import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import type { Extension } from "./types.ts";

/** Display summary of one loaded extension for registry surfaces. */
export interface ExtensionSummary {
  path: string;
  name: string;
  description: string;
  source: string;
}

/** Summaries for registry surfaces: name and description come from the
 *  package.json manifest, with the source spec kept secondary. */
export function buildExtensionSummaries(extensions: readonly Extension[]): ExtensionSummary[] {
  return extensions.map((ext) => {
    const source = ext.sourceInfo?.source ?? "";
    const isInline = ext.resolvedPath.startsWith("<inline:");
    const fallbackName = isInline ? ext.path : basename(ext.resolvedPath);
    if (isInline) {
      return { path: ext.path, name: fallbackName, description: "", source };
    }
    let name = fallbackName;
    let description = "";
    try {
      const manifest: unknown = JSON.parse(
        readFileSync(join(ext.resolvedPath, "package.json"), "utf-8"),
      );
      if (typeof manifest === "object" && manifest !== null) {
        const record = manifest as Record<string, unknown>;
        if (typeof record.name === "string" && record.name !== "") name = record.name;
        if (typeof record.description === "string") description = record.description;
      }
    } catch {
      // No readable manifest; keep the basename name and empty description.
    }
    return { path: ext.path, name, description, source };
  });
}
