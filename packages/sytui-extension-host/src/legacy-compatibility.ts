import type { JsonObject, JsonValue } from "@sytui/spec";

import type { LegacyExtensionApiCompatibility } from "./contracts.ts";

const LEGACY_COMPATIBILITY_KEYS = Object.freeze(["expiresAt"]);
const LEGACY_EXPIRY_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u;

export function parseLegacyExtensionApiCompatibility(
  value: JsonValue | undefined,
): LegacyExtensionApiCompatibility | null | undefined {
  if (value === undefined) return undefined;
  const object = asObject(value);
  if (object === null || !hasExactKeys(object)) return null;
  const expiresAt = object["expiresAt"];
  if (typeof expiresAt !== "string" || !isLegacyCompatibilityExpiry(expiresAt)) return null;
  return Object.freeze({ expiresAt });
}

export function isLegacyCompatibilityActive(
  compatibility: LegacyExtensionApiCompatibility,
  nowEpochMs: number,
): boolean {
  return Date.parse(compatibility.expiresAt) > nowEpochMs;
}

function isLegacyCompatibilityExpiry(value: string): boolean {
  if (!LEGACY_EXPIRY_PATTERN.test(value)) return false;
  const epochMs = Date.parse(value);
  return Number.isFinite(epochMs) && new Date(epochMs).toISOString() === value;
}

function asObject(value: JsonValue | undefined): JsonObject | null {
  return typeof value === "object" && value !== null && !isJsonArray(value) ? value : null;
}

function isJsonArray(value: JsonValue): value is readonly JsonValue[] {
  return Array.isArray(value);
}

function hasExactKeys(object: JsonObject): boolean {
  const keys = Object.keys(object);
  return keys.length === LEGACY_COMPATIBILITY_KEYS.length && keys[0] === "expiresAt";
}
