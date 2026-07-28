/**
 * Parse upstream's `CHANGELOG.md` shape: `## [x.y.z]` version headers,
 * `### Heading` sections underneath (upstream's own six: New Features, Added,
 * Changed, Fixed, Breaking Changes, Removed), `- ` bullets underneath those.
 */

export interface ChangelogSection {
  readonly heading: string;
  readonly bullets: string[];
}

export interface ChangelogVersionEntry {
  readonly version: string;
  readonly sections: ChangelogSection[];
}

const VERSION_HEADING_RE = /^##\s+\[?v?(\d+\.\d+\.\d+)\]?/;
const SECTION_HEADING_RE = /^###\s+(.+?)\s*$/;
const BULLET_RE = /^[-*]\s+(.+?)\s*$/;

export function parseChangelog(markdown: string): ChangelogVersionEntry[] {
  const entries: ChangelogVersionEntry[] = [];
  let current: ChangelogVersionEntry | undefined;
  let currentSection: ChangelogSection | undefined;

  for (const line of markdown.split("\n")) {
    const versionMatch = VERSION_HEADING_RE.exec(line);
    if (versionMatch !== null) {
      const version = versionMatch[1];
      if (version !== undefined) {
        current = { version, sections: [] };
        entries.push(current);
        currentSection = undefined;
      }
      continue;
    }
    if (current === undefined) continue; // preamble before the first version header

    const sectionMatch = SECTION_HEADING_RE.exec(line);
    if (sectionMatch !== null) {
      const heading = sectionMatch[1];
      if (heading !== undefined) {
        currentSection = { heading, bullets: [] };
        current.sections.push(currentSection);
      }
      continue;
    }

    if (currentSection === undefined) continue;
    const bulletMatch = BULLET_RE.exec(line);
    if (bulletMatch !== null) {
      const text = bulletMatch[1];
      if (text !== undefined) currentSection.bullets.push(text);
    }
  }
  return entries;
}

function parseSemver(version: string): [number, number, number] {
  const parts = version.split(".").map((part) => Number.parseInt(part, 10));
  return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0];
}

/** -1 / 0 / 1, like `Array.prototype.sort`'s comparator contract. */
export function compareSemver(a: string, b: string): number {
  const [aMajor, aMinor, aPatch] = parseSemver(a);
  const [bMajor, bMinor, bPatch] = parseSemver(b);
  if (aMajor !== bMajor) return aMajor - bMajor;
  if (aMinor !== bMinor) return aMinor - bMinor;
  return aPatch - bPatch;
}

/** Entries strictly newer than `lastReviewed`, oldest first. */
export function versionsSince(
  entries: readonly ChangelogVersionEntry[],
  lastReviewed: string,
): ChangelogVersionEntry[] {
  return entries
    .filter((entry) => compareSemver(entry.version, lastReviewed) > 0)
    .toSorted((a, b) => compareSemver(a.version, b.version));
}
