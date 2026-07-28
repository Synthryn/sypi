/**
 * Loading upstream's real CHANGELOG.md — the one network-touching seam in
 * this domain, isolated so every other module stays hermetically testable.
 * Prefers a live fetch (the fork's local vendor copy only reflects whatever
 * version was last vendored, per `packages/UPSTREAM.md`); falls back to that
 * vendored copy when offline or the fetch fails, and never throws.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { repoRoot } from "./root.ts";

/** Path upstream itself uses for this file inside its own monorepo. */
const UPSTREAM_CHANGELOG_PATH = "coding-agent/CHANGELOG.md";

export function vendoredChangelogPath(): string {
  return join(repoRoot(), "packages", "coding-agent", "CHANGELOG.md");
}

export function readVendoredChangelog(): string | undefined {
  const path = vendoredChangelogPath();
  return existsSync(path) ? readFileSync(path, "utf8") : undefined;
}

export async function fetchLiveChangelog(
  repoSlug: string,
  ref = "main",
): Promise<string | undefined> {
  const url = `https://raw.githubusercontent.com/${repoSlug}/${ref}/${UPSTREAM_CHANGELOG_PATH}`;
  try {
    const response = await fetch(url);
    return response.ok ? await response.text() : undefined;
  } catch {
    return undefined;
  }
}

export interface LoadedChangelog {
  readonly text: string;
  readonly source: "live" | "vendored";
}

export async function loadChangelog(repoSlug: string): Promise<LoadedChangelog | undefined> {
  const live = await fetchLiveChangelog(repoSlug);
  if (live !== undefined) return { text: live, source: "live" };
  const vendored = readVendoredChangelog();
  return vendored !== undefined ? { text: vendored, source: "vendored" } : undefined;
}
