/**
 * Ties the changelog sweep to the decision-row scaffolding. `triageVersion`
 * is the mechanical half (bucket sweep + out-of-scope rollup); it never picks
 * `adopt`/`decline`/`defer` — `unrecordedCandidates` is what makes a bullet
 * with no recorded decision visible instead of silently dropped.
 */
import type { ChangelogVersionEntry } from "./changelog.ts";
import { type DecisionFile, rowKey } from "./state.ts";
import { type Bucket, classifyBullet } from "./triage.ts";

export interface TriageCandidate {
  readonly version: string;
  readonly section: string;
  readonly bucket: Bucket;
  readonly summary: string;
}

export interface VersionTriage {
  readonly version: string;
  readonly candidates: TriageCandidate[];
  readonly outOfScopeCount: number;
}

/** One bullet in more than one bucket yields one candidate per matched bucket. */
export function triageVersion(entry: ChangelogVersionEntry): VersionTriage {
  const candidates: TriageCandidate[] = [];
  let outOfScopeCount = 0;
  for (const section of entry.sections) {
    for (const bullet of section.bullets) {
      const buckets = classifyBullet(bullet, section.heading);
      if (buckets.length === 0) {
        outOfScopeCount += 1;
        continue;
      }
      for (const bucket of buckets) {
        candidates.push({
          version: entry.version,
          section: section.heading,
          bucket,
          summary: bullet,
        });
      }
    }
  }
  return { version: entry.version, candidates, outOfScopeCount };
}

/** Per-version rollup line — never silence, never a line-by-line cost. */
export function outOfScopeRollupLine(triage: VersionTriage): string {
  return `${triage.version}: ${triage.outOfScopeCount} out-of-scope bullet(s) skipped`;
}

/**
 * Candidates with no matching row in `recorded` yet — the review is not done
 * until this list is empty. This is the visibility mechanism: a candidate
 * that never gets a decision stays on this list forever, not silently gone.
 */
export function unrecordedCandidates(
  candidates: readonly TriageCandidate[],
  recorded: DecisionFile,
): TriageCandidate[] {
  const known = new Set(recorded.rows.map((row) => rowKey(row)));
  return candidates.filter((candidate) => !known.has(rowKey(candidate)));
}
