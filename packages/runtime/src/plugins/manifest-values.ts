import { MAX_CONTROL_FRAME_BYTES } from "../../../protocol/src/session-contract.ts";
import type { PluginImpactRejectionReason } from "./impact.ts";

export const MAX_TOTAL_METADATA_BYTES = 16 * 1024 * 1024;

export const MAX_TEXT_LENGTH = 4_096;

const MAX_SHORT_TEXT_LENGTH = 256;

export const MAX_ARRAY_ITEMS = 4_096;

export const MAX_MANIFEST_BYTES = MAX_CONTROL_FRAME_BYTES;

export type PluginManifestRejectionReason =
  | PluginImpactRejectionReason
  | "unsafe-path"
  | "duplicate-manifest-file"
  | "safe-open-unavailable"
  | "unsupported-manifest-version"
  | "unsupported-host-compatibility"
  | "unsupported-platform"
  | "unsupported-runtime";

export class ManifestRejection extends Error {
  readonly reason: PluginManifestRejectionReason;

  /** `field` names the manifest key at fault and goes in the message; `reason` stays one word for code. */
  constructor(reason: PluginManifestRejectionReason, field?: string, detail?: string) {
    const about = field === undefined ? detail : `manifest field "${field}"`;
    super(about === undefined ? reason : `${reason}: ${about}`);
    this.reason = reason;
  }
}

export function reject(reason: PluginManifestRejectionReason, field?: string): never {
  throw new ManifestRejection(reason, field);
}

export function required<T>(value: T | undefined, field: string): T {
  return value ?? reject("invalid-metadata", field);
}

export function object(value: unknown): Record<string, unknown> | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
  return value as Record<string, unknown>;
}

export function exactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return (
    keys.every((key) => Object.hasOwn(value, key)) &&
    Object.keys(value).every((key) => keys.includes(key))
  );
}

export function text(value: unknown, maxLength = MAX_SHORT_TEXT_LENGTH): string | undefined {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > maxLength ||
    value.trim() !== value
  ) {
    return undefined;
  }
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0;
    if (code <= 0x1f || code === 0x7f) return undefined;
  }
  return value;
}

export function stringArray(
  value: unknown,
  maxItems = MAX_ARRAY_ITEMS,
): readonly string[] | undefined {
  if (!Array.isArray(value) || value.length > maxItems) return undefined;
  const result: string[] = [];
  for (const item of value) {
    const parsed = text(item, MAX_TEXT_LENGTH);
    if (parsed === undefined) return undefined;
    result.push(parsed);
  }
  return result;
}

function parseVersion(value: string): readonly [number, number, number] | undefined {
  const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/u.exec(value);
  if (match === null) return undefined;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (![major, minor, patch].every(Number.isSafeInteger)) return undefined;
  return [major, minor, patch];
}

export function validPinnedVersion(value: string): boolean {
  const match =
    /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/u.exec(
      value,
    );
  return (
    match !== null &&
    parseVersion(`${match[1]}.${match[2]}.${match[3]}`) !== undefined &&
    (match[4]?.split(".") ?? []).every(
      (identifier) =>
        !/^\d+$/u.test(identifier) || identifier === "0" || !identifier.startsWith("0"),
    )
  );
}

// shortcut: only exact, caret, >= and x ranges, joined by " || "; extend when a manifest needs more.
export function supportedRange(value: string): boolean {
  return value.split(" || ").every(supportedComparator);
}

function supportedComparator(value: string): boolean {
  return (
    parseVersion(value) !== undefined ||
    /^>=(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/u.test(value) ||
    /^\^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/u.test(value) ||
    /^(?:0|[1-9]\d*)\.x$/u.test(value) ||
    /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.x$/u.test(value)
  );
}

export function versionSatisfies(range: string, version: string): boolean {
  return range.split(" || ").some((comparator) => satisfiesComparator(comparator, version));
}

/**
 * Whether the running SyPi satisfies a manifest's `engines.sypi`. A pre-release counts as the
 * release it leads to: `0.2.0-alpha.1` already has what `>=0.2.0` asks for.
 */
export function engineAccepts(range: string, running: string): boolean {
  return versionSatisfies(range, running.replace(/[-+].*$/u, ""));
}

function satisfiesComparator(range: string, version: string): boolean {
  const actual = parseVersion(version);
  if (actual === undefined) return false;

  const floor = range.startsWith(">=") ? parseVersion(range.slice(2)) : undefined;
  if (floor !== undefined) return compareVersion(actual, floor) >= 0;

  const exact = parseVersion(range);
  if (exact !== undefined) return actual.every((part, index) => part === exact[index]);

  const caret = /^\^((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*))$/u.exec(range);
  if (caret !== null) {
    const minimum = parseVersion(caret[1] ?? "");
    if (minimum === undefined) return false;
    if (minimum[0] > 0) {
      return actual[0] === minimum[0] && compareVersion(actual, minimum) >= 0;
    }
    if (minimum[1] > 0) {
      return actual[0] === 0 && actual[1] === minimum[1] && compareVersion(actual, minimum) >= 0;
    }
    return actual[0] === 0 && actual[1] === 0 && actual[2] === minimum[2];
  }

  const major = /^(0|[1-9]\d*)\.x$/u.exec(range);
  if (major !== null) return actual[0] === Number(major[1]);

  const minor = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.x$/u.exec(range);
  return minor !== null && actual[0] === Number(minor[1]) && actual[1] === Number(minor[2]);
}

function compareVersion(left: readonly number[], right: readonly number[]): number {
  for (let index = 0; index < 3; index++) {
    const leftPart = left[index] ?? 0;
    const rightPart = right[index] ?? 0;
    if (leftPart !== rightPart) return leftPart < rightPart ? -1 : 1;
  }
  return 0;
}
