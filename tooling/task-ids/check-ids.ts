/**
 * Ticket ids are unique only within a directory. `tasks/` and
 * `tasks/archive/` are scanned separately by every existing tool, so the same
 * `T-<n>` id can exist as two unrelated files without either directory
 * noticing. This walks both and reports every id that collides, naming both
 * files, so a collision is visible instead of silently resolving to whichever
 * file a lookup happens to open first. Run on demand; not part of the gate.
 *
 * `tasks/` restarted its numbering on 2026-07-28 while `tasks/archive/` kept
 * the original run from 2026-07-13, so every id at or below
 * KNOWN_RESTART_BAND_MAX collides by construction: 237 pairs, none
 * byte-identical, none a stale copy. Reporting those as failures on every run
 * would train people to ignore the check within a week, so only a collision
 * above the band - or one that does not match the exact known shape of one
 * file in each directory - counts as new.
 */
import { readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const TICKET_DIRS = ["tasks", "tasks/archive"];
const TICKET_FILE = /^(T-\d+)\.md$/u;
const KNOWN_RESTART_BAND_MAX = 239;

export type CollisionStatus = "known" | "new";

export type IdCollision = {
  readonly id: string;
  readonly paths: readonly string[];
  readonly status: CollisionStatus;
};

export type ScanResult = {
  readonly filesScanned: number;
  readonly collisions: readonly IdCollision[];
};

/**
 * Groups every `T-<n>.md` found directly under each directory by id. A
 * directory that does not exist is skipped rather than treated as an error -
 * `tasks/` is gitignored project-management state, not guaranteed present in
 * every checkout. Not recursive, so a namespaced subdirectory such as
 * `tasks/archive/nested/` is never walked into.
 */
function groupTicketFilesById(dirs: readonly string[]): Map<string, string[]> {
  const byId = new Map<string, string[]>();
  for (const dir of dirs) {
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      continue;
    }
    for (const entry of entries) {
      const id = TICKET_FILE.exec(entry)?.[1];
      if (id === undefined) continue;
      const path = join(dir, entry);
      const existing = byId.get(id);
      if (existing === undefined) byId.set(id, [path]);
      else existing.push(path);
    }
  }
  return byId;
}

/**
 * A collision is "known" only when it is exactly the restart-band shape: one
 * file in each directory, at or below the recorded ceiling. Anything else - a
 * third file, or an id above the band - is new even if the id happens to fall
 * inside the band, since that is not the shape the restart produced.
 */
function classify(id: string, pathCount: number, restartBandMax: number): CollisionStatus {
  const numeric = Number(id.slice(2));
  return pathCount === 2 && numeric <= restartBandMax ? "known" : "new";
}

/** Scans the given directories and reports every id backed by more than one file. */
export function scanForIdCollisions(
  dirs: readonly string[],
  restartBandMax: number = KNOWN_RESTART_BAND_MAX,
): ScanResult {
  const byId = groupTicketFilesById(dirs);
  let filesScanned = 0;
  const collisions: IdCollision[] = [];
  for (const [id, paths] of byId) {
    filesScanned += paths.length;
    if (paths.length > 1) {
      collisions.push({
        id,
        paths: paths.toSorted(),
        status: classify(id, paths.length, restartBandMax),
      });
    }
  }
  return { filesScanned, collisions: collisions.toSorted((a, b) => a.id.localeCompare(b.id)) };
}

export function formatScanResult(result: ScanResult): string {
  const known = result.collisions.filter((c) => c.status === "known");
  const fresh = result.collisions.filter((c) => c.status === "new");
  const lines: string[] = [];

  // A count, not the roster: listing all of them every run is the noise this
  // check exists to avoid, and each one is inspectable through the ids either
  // directory already carries.
  if (known.length > 0) {
    lines.push(
      `tracker ids: ${known.length} collision(s) predate the 2026-07-28 numbering restart and are expected`,
    );
  }

  if (fresh.length > 0) {
    for (const c of fresh) {
      lines.push(`tracker ids: ${c.id} exists as more than one file:\n  ${c.paths.join("\n  ")}`);
    }
  } else {
    lines.push(
      `tracker ids: ok - ${result.filesScanned} ticket file(s) scanned, no new id collision`,
    );
  }

  return lines.join("\n\n");
}

function main(): void {
  const dirs = TICKET_DIRS.map((d) => resolve(ROOT, d));
  const result = scanForIdCollisions(dirs);
  const hasNew = result.collisions.some((c) => c.status === "new");
  if (hasNew) {
    console.error(formatScanResult(result));
    process.exitCode = 1;
  } else {
    console.log(formatScanResult(result));
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
