import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { resolve, sep } from "node:path";
import type { Configuration } from "./config.ts";
import { scanText, type Finding } from "./scan.ts";
import type { FindingStatus, ScanStore, StoredFinding, StoredScan } from "./store.ts";

export const STATUSES: readonly FindingStatus[] = ["still-present", "moved", "fixed", "file-gone"];

/** Current findings of one file under the scan's own settings; undefined when the file is gone. */
function current(
  base: string,
  path: string,
  config: Configuration,
): readonly Finding[] | undefined {
  const full = resolve(base, path);
  if (full !== base && !full.startsWith(base + sep)) return undefined;
  try {
    // A symlink or an oversize file is never scanned, so nothing there can still match.
    const stat = lstatSync(full);
    if (!stat.isFile() || stat.size > config.maxFileBytes) return [];
    if (!realpathSync(full).startsWith(base + sep)) return [];
    return scanText(path, readFileSync(full, "utf8"), config);
  } catch {
    return undefined;
  }
}

/**
 * Re-evaluates every finding of a stored scan with its rule at its file, writes the outcome back
 * (moved findings get their new line) and returns the scan. Does not touch the scan's own counts.
 */
export function validate(
  store: ScanStore,
  scan: StoredScan,
  workspace: string,
  config: Configuration,
  now: Date = new Date(),
): StoredScan {
  const base = realpathSync(workspace);
  const rescan: Configuration = { ...config, ...scan.settings };
  const files = new Map<string, readonly Finding[] | undefined>();
  const claimed = new Set<Finding>();
  const status = new Map<StoredFinding, { status: FindingStatus; line: number }>();
  const at = (path: string) => {
    if (!files.has(path)) files.set(path, current(base, path, rescan));
    return files.get(path);
  };
  // Pass 1 settles findings still at their line, so pass 2 only hands out matches nobody holds.
  for (const f of scan.findings) {
    const found = at(f.path);
    if (found === undefined) status.set(f, { status: "file-gone", line: f.line });
    else {
      const same = found.find((c) => c.rule === f.rule && c.line === f.line && !claimed.has(c));
      if (same) {
        claimed.add(same);
        status.set(f, { status: "still-present", line: f.line });
      }
    }
  }
  for (const f of scan.findings) {
    if (status.has(f)) continue;
    const open = (at(f.path) ?? []).filter((c) => c.rule === f.rule && !claimed.has(c));
    const near = open.find((c) => c.snippet === f.snippet) ?? open[0];
    if (near) claimed.add(near);
    status.set(f, near ? { status: "moved", line: near.line } : { status: "fixed", line: f.line });
  }
  const counts = Object.fromEntries(STATUSES.map((s) => [s, 0])) as Record<FindingStatus, number>;
  const findings = scan.findings.map((f) => {
    const result = status.get(f) as { status: FindingStatus; line: number };
    counts[result.status] += 1;
    return { ...f, line: result.line, status: result.status };
  });
  const updated: StoredScan = { ...scan, findings, validation: { at: now.toISOString(), counts } };
  store.write(updated);
  return updated;
}

export const validationLine = (scan: StoredScan): string => {
  const counts = scan.validation?.counts;
  return counts
    ? `Scan ${scan.id}: ${scan.findings.length} checked, ${counts["still-present"]} still present, ${counts.moved} moved, ${counts.fixed} fixed, ${counts["file-gone"]} file gone`
    : `Scan ${scan.id}: not validated`;
};
