export interface Semver {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
  /** Pre-release identifiers, empty for a release. */
  readonly pre: readonly string[];
  /** The version text as found, e.g. `1.2.3-rc.1`. */
  readonly text: string;
}

const FOUND = /(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/u;

/** The first x.y.z[-pre] in `name` (`v1.2.3`, `app-1.2.3`), or undefined. */
export function semverOf(name: string): Semver | undefined {
  const m = FOUND.exec(name);
  if (!m) return undefined;
  const [major, minor, patch] = [m[1], m[2], m[3]].map(Number);
  if (![major, minor, patch].every((n) => Number.isSafeInteger(n))) return undefined;
  return {
    major: major ?? 0,
    minor: minor ?? 0,
    patch: patch ?? 0,
    pre: m[4] === undefined ? [] : m[4].split("."),
    text: m[0],
  };
}

function comparePre(a: readonly string[], b: readonly string[]): number {
  // A release outranks any of its pre-releases.
  if (a.length === 0 || b.length === 0) return b.length - a.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const [x, y] = [a[i], b[i]];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    const [nx, ny] = [/^\d+$/u.test(x), /^\d+$/u.test(y)];
    if (nx && ny) {
      if (Number(x) !== Number(y)) return Number(x) - Number(y);
    } else if (nx !== ny) return nx ? -1 : 1;
    else if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

export const compareSemver = (a: Semver, b: Semver): number =>
  a.major - b.major || a.minor - b.minor || a.patch - b.patch || comparePre(a.pre, b.pre);

export type Bump = "major" | "minor" | "patch" | "none";

/** The version after `base` for `bump`; a pre-release base becomes its own release. */
export function nextVersion(base: Semver, bump: Exclude<Bump, "none">): string {
  if (base.pre.length > 0) return `${base.major}.${base.minor}.${base.patch}`;
  if (bump === "major") return `${base.major + 1}.0.0`;
  if (bump === "minor") return `${base.major}.${base.minor + 1}.0`;
  return `${base.major}.${base.minor}.${base.patch + 1}`;
}
