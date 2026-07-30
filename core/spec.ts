/**
 * sypi-core/spec — the spec set this build implements and the extension API's
 * own version line, both `major.minor`. Mirrors `spec/manifest.json`; the spec
 * checker fails the gate on drift, so these literals are never edited alone.
 */

/** The immutable spec set this build implements. */
export const SPEC_SET = "0.2";

/** The extension API's version line, coupled one way to {@link SPEC_SET}. */
export const EXTENSION_API_VERSION = "0.1";

const TWO_PART = /^(0|[1-9]\d*)\.(0|[1-9]\d*)$/u;
const COMPARATOR = /^(>=|<=|>|<|=)?(0|[1-9]\d*)\.(0|[1-9]\d*)$/u;

type TwoPart = readonly [major: bigint, minor: bigint];

function parseTwoPart(value: string): TwoPart | undefined {
  const m = TWO_PART.exec(value);
  const major = m?.[1];
  const minor = m?.[2];
  return major === undefined || minor === undefined ? undefined : [BigInt(major), BigInt(minor)];
}

function compareTwoPart(a: TwoPart, b: TwoPart): number {
  if (a[0] !== b[0]) return a[0] < b[0] ? -1 : 1;
  if (a[1] !== b[1]) return a[1] < b[1] ? -1 : 1;
  return 0;
}

/** Whether `range` uses the extension API's supported comparator grammar. */
export function isValidExtensionApiRange(range: string): boolean {
  const terms = range
    .trim()
    .split(/\s+/u)
    .filter((term) => term !== "");
  return terms.length > 0 && terms.every((term) => COMPARATOR.test(term));
}

/**
 * Space-separated `major.minor` comparators that must all hold; a bare version
 * means `=`. Malformed input returns false rather than throwing — the caller
 * refuses the load with the same remedy it gives a missing range.
 */
export function satisfiesRange(version: string, range: string): boolean {
  const target = parseTwoPart(version);
  if (target === undefined || !isValidExtensionApiRange(range)) return false;
  const terms = range
    .trim()
    .split(/\s+/u)
    .filter((t) => t !== "");
  if (terms.length === 0) return false;
  for (const term of terms) {
    const m = COMPARATOR.exec(term);
    if (m === null) return false;
    const major = m[2];
    const minor = m[3];
    if (major === undefined || minor === undefined) return false;
    const bound: TwoPart = [BigInt(major), BigInt(minor)];
    const order = compareTwoPart(target, bound);
    switch (m[1] ?? "=") {
      case ">=":
        if (order < 0) return false;
        break;
      case "<=":
        if (order > 0) return false;
        break;
      case ">":
        if (order <= 0) return false;
        break;
      case "<":
        if (order >= 0) return false;
        break;
      default:
        if (order !== 0) return false;
        break;
    }
  }
  return true;
}

/** Does an extension declaring `range` load against this build? */
export function extensionApiSatisfies(range: string): boolean {
  return satisfiesRange(EXTENSION_API_VERSION, range);
}
