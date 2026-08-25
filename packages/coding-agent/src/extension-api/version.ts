/**
 * The extension API's own version contract: the version string ships from the
 * barrel (check-spec mirrors it), and the comparator-grammar checkers here are
 * what the loader gate applies to a manifest's declared `extensionApi` range.
 */

const TWO_PART = /^(0|[1-9]\d*)\.(0|[1-9]\d*)$/u;
const COMPARATOR = /^(>=|<=|>|<|=)?(0|[1-9]\d*)\.(0|[1-9]\d*)$/u;

type TwoPart = readonly [major: bigint, minor: bigint];

function parseTwoPart(value: string): TwoPart | undefined {
  const match = TWO_PART.exec(value);
  const major = match?.[1];
  const minor = match?.[2];
  return major === undefined || minor === undefined ? undefined : [BigInt(major), BigInt(minor)];
}

function compareTwoPart(left: TwoPart, right: TwoPart): number {
  if (left[0] !== right[0]) return left[0] < right[0] ? -1 : 1;
  if (left[1] !== right[1]) return left[1] < right[1] ? -1 : 1;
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

/** Whether every comparator in `range` accepts `version`. */
export function satisfiesExtensionApi(version: string, range: string): boolean {
  const target = parseTwoPart(version);
  if (target === undefined || !isValidExtensionApiRange(range)) return false;
  const terms = range
    .trim()
    .split(/\s+/u)
    .filter((term) => term !== "");
  for (const term of terms) {
    const match = COMPARATOR.exec(term);
    const major = match?.[2];
    const minor = match?.[3];
    if (major === undefined || minor === undefined) return false;
    const order = compareTwoPart(target, [BigInt(major), BigInt(minor)]);
    switch (match?.[1] ?? "=") {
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
