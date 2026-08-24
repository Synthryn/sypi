/**
 * SyTUI's public extension API is versioned independently from the core scene
 * contract.  A host must check a package's declaration before it imports or
 * starts extension code.
 */
export const SYTUI_EXTENSION_API_VERSION = "0.4" as const;
export const SYTUI_EXTENSION_API_RANGE = ">=0.4 <0.5" as const;
export const EXTENSION_API_VERSION = SYTUI_EXTENSION_API_VERSION;
export const EXTENSION_API_RANGE = SYTUI_EXTENSION_API_RANGE;

const COMPARATOR_PATTERN = /^(>=|<=|>|<|=)?(0|[1-9]\d*)\.(0|[1-9]\d*)$/u;
const VERSION_PATTERN = /^(0|[1-9]\d*)\.(0|[1-9]\d*)$/u;
const MAX_EXTENSION_API_RANGE_LENGTH = 256;

type VersionParts = readonly [major: bigint, minor: bigint];

/** Return whether a value is a closed, supported major.minor range. */
export function isValidExtensionApiRange(value: unknown): value is string {
  if (typeof value !== "string" || value.length > MAX_EXTENSION_API_RANGE_LENGTH) return false;
  const terms = termsOf(value);
  return terms.length > 0 && terms.every((term) => COMPARATOR_PATTERN.test(term));
}

/** Return whether a value is one canonical major.minor API version. */
export function isValidExtensionApiVersion(value: unknown): value is string {
  return typeof value === "string" && value.length <= 64 && parseVersion(value) !== undefined;
}

/** Return whether every comparator in a range accepts one API version. */
export function satisfiesExtensionApi(version: unknown, range: unknown): boolean {
  const target = parseVersion(version);
  if (target === undefined || !isValidExtensionApiRange(range)) return false;
  for (const term of termsOf(range)) {
    const match = COMPARATOR_PATTERN.exec(term);
    const major = match?.[2];
    const minor = match?.[3];
    if (major === undefined || minor === undefined) return false;
    const comparison = compareVersions(target, [BigInt(major), BigInt(minor)]);
    switch (match?.[1] ?? "=") {
      case ">=":
        if (comparison < 0) return false;
        break;
      case "<=":
        if (comparison > 0) return false;
        break;
      case ">":
        if (comparison <= 0) return false;
        break;
      case "<":
        if (comparison >= 0) return false;
        break;
      default:
        if (comparison !== 0) return false;
        break;
    }
  }
  return true;
}

function termsOf(value: string): readonly string[] {
  return value
    .trim()
    .split(/\s+/u)
    .filter((term) => term.length > 0);
}

function parseVersion(value: unknown): VersionParts | undefined {
  if (typeof value !== "string" || value.length > 64) return undefined;
  const match = VERSION_PATTERN.exec(value);
  const major = match?.[1];
  const minor = match?.[2];
  return major === undefined || minor === undefined ? undefined : [BigInt(major), BigInt(minor)];
}

function compareVersions(left: VersionParts, right: VersionParts): number {
  if (left[0] !== right[0]) return left[0] < right[0] ? -1 : 1;
  if (left[1] !== right[1]) return left[1] < right[1] ? -1 : 1;
  return 0;
}
