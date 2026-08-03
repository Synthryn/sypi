/**
 * Extension-API range gate. An extension package declares the extension-API
 * versions it was built against; a package whose declared range excludes this
 * build is refused before its module is imported, with the remedy stated.
 *
 * Each extension is bound to its nearest package manifest. Missing, malformed,
 * unreadable, or incompatible declarations fail closed before module import.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  EXTENSION_API_VERSION,
  isValidExtensionApiRange,
  satisfiesExtensionApi,
} from "../extension-api.ts";
import { parseSypiPackageManifest } from "./package-manifest.ts";

export { satisfiesExtensionApi } from "../extension-api.ts";

type ExtensionApiDeclaration =
  | { readonly status: "declared"; readonly range: string }
  | { readonly status: "missing" }
  | { readonly status: "legacy" }
  | { readonly status: "invalid" };

/** Owning-package declaration keyed by the directory lookup started from. */
const declaredCache = new Map<string, ExtensionApiDeclaration>();

export function clearExtensionApiCache(): void {
  declaredCache.clear();
}

function readDeclaration(packageJsonPath: string): ExtensionApiDeclaration {
  try {
    const parsed = parseSypiPackageManifest(readFileSync(packageJsonPath, "utf-8"));
    if (parsed.status === "absent") return { status: "missing" };
    if (parsed.status === "invalid") {
      return parsed.issue === "legacy-namespace" ? { status: "legacy" } : { status: "invalid" };
    }
    if (parsed.manifest.kind !== "extension") return { status: "missing" };
    return isValidExtensionApiRange(parsed.manifest.extensionApi)
      ? { status: "declared", range: parsed.manifest.extensionApi }
      : { status: "invalid" };
  } catch {
    return { status: "invalid" };
  }
}

/**
 * The declaration from the nearest package manifest at or above `dir`.
 * Lookup stops at that manifest even when its declaration is absent or bad, so
 * an extension package cannot inherit compatibility from an unrelated parent.
 */
function extensionApiDeclaration(dir: string): ExtensionApiDeclaration {
  const cached = declaredCache.get(dir);
  if (cached !== undefined) return cached;

  const chain: string[] = [];
  let current = dir;
  let found: ExtensionApiDeclaration = { status: "missing" };
  for (;;) {
    chain.push(current);
    const manifest = join(current, "package.json");
    if (existsSync(manifest)) {
      found = readDeclaration(manifest);
      break;
    }
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  for (const entry of chain) declaredCache.set(entry, found);
  return found;
}

/**
 * The refusal for an extension whose entry module sits at `entryPath`, or
 * undefined when it may load. `name` is the extension's display name.
 */
export function extensionApiRefusal(entryPath: string, name: string): string | undefined {
  const declaration = extensionApiDeclaration(dirname(entryPath));
  if (declaration.status === "missing") {
    return `${name} does not declare sypi.extensionApi - update the extension package for this build`;
  }
  if (declaration.status === "invalid") {
    return `${name} has an invalid sypi.extensionApi declaration - set a supported major.minor range`;
  }
  if (declaration.status === "legacy") {
    return `${name} uses a legacy manifest namespace - remove pi, piConfig, or sypiConfig and declare sypi.extensionApi`;
  }
  if (satisfiesExtensionApi(EXTENSION_API_VERSION, declaration.range)) return undefined;
  return `${name} needs extension api ${declaration.range} but this build is ${EXTENSION_API_VERSION} - update the extension, or run a build in its range`;
}
