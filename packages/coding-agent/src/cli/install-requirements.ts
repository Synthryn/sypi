/**
 * What `sypi install` tells the user about a source's external requirements
 * before asking for --accept-requirements.
 */
import { type IndexEntry, readCatalog } from "../core/catalog/index.ts";

/**
 * The catalog entry an install source names, if any. Catalog specs are pinned
 * to an exact version, so a user who types the package without one still
 * matches. The catalog is read untrusted: this decides what the user is told
 * before any trust prompt, so a project override must not be able to describe
 * a source as requirement-free.
 */
function catalogEntryForInstallSource(cwd: string, source: string): IndexEntry | undefined {
  return readCatalog(cwd).extensions.find((entry) => {
    if (entry.source.kind !== "remote") return false;
    if (entry.source.spec === source) return true;
    const at = entry.source.spec.lastIndexOf("@");
    return at > "npm:".length && entry.source.spec.slice(0, at) === source;
  });
}

/**
 * A warning that fires for every install teaches the user to ignore it, so the
 * unknown-requirements text is reserved for a source the catalog does not
 * describe.
 */
export function installRequirementsNotice(cwd: string, source: string): string {
  const entry = catalogEntryForInstallSource(cwd, source);
  if (entry === undefined) {
    return `No catalog metadata is available for ${source}, so its external requirements are unknown. It will run with your user privileges.`;
  }
  if (entry.requirements === undefined) {
    return `${entry.name} does not declare its external requirements in the catalog, so they are unknown. It will run with your user privileges.`;
  }
  if (entry.requirements.length === 0) {
    return `${entry.name} declares no external requirements in the catalog. It will run with your user privileges.`;
  }
  const declared = entry.requirements
    .map((requirement) => `${requirement.name} (${requirement.kind})`)
    .join(", ");
  return `${entry.name} declares these external requirements in the catalog: ${declared}. It will run with your user privileges.`;
}
