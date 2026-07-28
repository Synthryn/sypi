/**
 * sypi-core/spec — the spec set this build implements and the extension API's
 * own version line, both `major.minor`. Mirrors `spec/manifest.json`; the spec
 * checker fails the gate on drift, so these literals are never edited alone.
 */

/** The immutable spec set this build implements. */
export const SPEC_SET = "0.1";

/** The extension API's version line, coupled one way to {@link SPEC_SET}. */
export const EXTENSION_API_VERSION = "0.1";

const TWO_PART = /^(0|[1-9]\d*)\.(0|[1-9]\d*)$/u;
const COMPARATOR = /^(>=|<=|>|<|=)?(0|[1-9]\d*)\.(0|[1-9]\d*)$/u;

const MINOR_SPACE = 1_000_000;

function ordinal(major: number, minor: number): number {
  return major * MINOR_SPACE + minor;
}

function parseTwoPart(value: string): number | undefined {
  const m = TWO_PART.exec(value);
  return m === null ? undefined : ordinal(Number(m[1]), Number(m[2]));
}

/**
 * Space-separated `major.minor` comparators that must all hold; a bare version
 * means `=`. Malformed input returns false rather than throwing — the caller
 * refuses the load with the same remedy it gives a missing range.
 */
export function satisfiesRange(version: string, range: string): boolean {
  const target = parseTwoPart(version);
  if (target === undefined) return false;
  const terms = range
    .trim()
    .split(/\s+/u)
    .filter((t) => t !== "");
  if (terms.length === 0) return false;
  for (const term of terms) {
    const m = COMPARATOR.exec(term);
    if (m === null) return false;
    const bound = ordinal(Number(m[2]), Number(m[3]));
    switch (m[1] ?? "=") {
      case ">=":
        if (!(target >= bound)) return false;
        break;
      case "<=":
        if (!(target <= bound)) return false;
        break;
      case ">":
        if (!(target > bound)) return false;
        break;
      case "<":
        if (!(target < bound)) return false;
        break;
      default:
        if (target !== bound) return false;
        break;
    }
  }
  return true;
}

/** Does an extension declaring `range` load against this build? */
export function extensionApiSatisfies(range: string): boolean {
  return satisfiesRange(EXTENSION_API_VERSION, range);
}
