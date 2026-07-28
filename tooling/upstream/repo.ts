/**
 * Re-derive upstream's GitHub repo slug from the fork's own config, never a
 * hardcoded literal — the slug has moved twice already (`badlogic/pi-mono` →
 * `earendil-works/pi-mono` → `earendil-works/pi`). The vendored packages under
 * `packages/*\/package.json` each carry a `repository.url` pointing at
 * upstream; every re-vendor rewrites those fields, so reading them fresh each
 * run tracks the fork's actual source without this code ever naming it.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { repoRoot } from "./root.ts";

/** Every vendored package's manifest, relative to the repo root. */
const VENDORED_MANIFESTS = [
  "packages/coding-agent/package.json",
  "packages/agent/package.json",
  "packages/ai/package.json",
  "packages/server/package.json",
  "packages/tui/package.json",
  "packages/storage/sqlite-node/package.json",
] as const;

const GITHUB_URL_RE = /github\.com[:/]+([^/]+)\/([^/]+?)(?:\.git)?\/?$/;

function slugFromRepositoryUrl(url: string): string | undefined {
  const match = GITHUB_URL_RE.exec(url.replace(/^git\+/, ""));
  if (match === null) return undefined;
  const owner = match[1];
  const repo = match[2];
  if (owner === undefined || repo === undefined) return undefined;
  return `${owner}/${repo}`;
}

function readRepositoryUrl(manifestPath: string): string | undefined {
  if (!existsSync(manifestPath)) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(manifestPath, "utf8"));
  } catch {
    return undefined; // malformed manifest — a re-vendor mid-write, skip it
  }
  if (typeof parsed !== "object" || parsed === null) return undefined;
  const repository = (parsed as { repository?: unknown }).repository;
  if (typeof repository !== "object" || repository === null) return undefined;
  const url = (repository as { url?: unknown }).url;
  return typeof url === "string" ? url : undefined;
}

export interface DerivedRepo {
  /** `owner/repo`, read fresh from the vendored manifests this run. */
  readonly slug: string;
  /** Manifest paths (repo-relative) whose `repository.url` produced `slug`. */
  readonly agreeing: string[];
  /** Manifest paths whose `repository.url` named a DIFFERENT slug. */
  readonly disagreeing: string[];
}

/**
 * Reads every vendored manifest's `repository.url` and returns the slug the
 * majority agree on. `undefined` only when no manifest yields a usable slug
 * at all (e.g. `packages/` absent before first vendor) — never a guess.
 */
export function deriveSourceRepo(root: string = repoRoot()): DerivedRepo | undefined {
  const bySlug = new Map<string, string[]>();
  for (const manifest of VENDORED_MANIFESTS) {
    const url = readRepositoryUrl(join(root, manifest));
    if (url === undefined) continue;
    const slug = slugFromRepositoryUrl(url);
    if (slug === undefined) continue;
    const existing = bySlug.get(slug) ?? [];
    existing.push(manifest);
    bySlug.set(slug, existing);
  }
  if (bySlug.size === 0) return undefined;

  let winner: [string, string[]] | undefined;
  for (const entry of bySlug) {
    if (winner === undefined || entry[1].length > winner[1].length) winner = entry;
  }
  if (winner === undefined) return undefined; // unreachable (bySlug non-empty), narrows the type

  const [slug, agreeing] = winner;
  const disagreeing = [...bySlug.entries()]
    .filter(([candidate]) => candidate !== slug)
    .flatMap(([, manifests]) => manifests);
  return { slug, agreeing, disagreeing };
}
