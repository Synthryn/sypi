import type { JsonObject, JsonValue } from "@sytui/spec";

export type PrivacyMode = "redacted" | "full";

export const PRIVACY_LIMITS = Object.freeze({
  maxDepth: 8,
  maxEntries: 64,
  maxStringLength: 256,
});

const SECRET_KEY_PATTERN =
  /(?:api[-_]?key|access[-_]?token|auth[-_]?token|credential|password|passwd|private[-_]?key|secret|session[-_]?token)/iu;
const SECRET_VALUE_PATTERN =
  /\b(?:bearer\s+[A-Za-z0-9._~+/=-]{4,}|(?:gh[oprsu]|github_pat|glpat|npm|pk|rk|sk|xox[baprs])[-_][A-Za-z0-9_-]{4,}|AKIA[0-9A-Z]{16})\b/iu;

export function redactJsonValue(value: JsonValue, mode: PrivacyMode = "redacted"): JsonValue {
  return redactValue(value, mode, 0, null);
}

export function redactText(value: string, mode: PrivacyMode = "redacted"): string {
  if (mode === "redacted" && SECRET_VALUE_PATTERN.test(value)) return "<redacted>";
  const sanitized = sanitizeText(value);
  if (sanitized.length <= PRIVACY_LIMITS.maxStringLength) return sanitized;
  return `<text:length=${value.length}>`;
}

function redactValue(
  value: JsonValue,
  mode: PrivacyMode,
  depth: number,
  key: string | null,
): JsonValue {
  if (key !== null && mode === "redacted" && SECRET_KEY_PATTERN.test(key)) return "<redacted>";
  if (typeof value === "string") return redactText(value, mode);
  if (typeof value === "number" || typeof value === "boolean" || value === null) return value;
  if (depth >= PRIVACY_LIMITS.maxDepth) return "<depth-limit>";
  if (isJsonArray(value)) {
    const limited = value
      .slice(0, PRIVACY_LIMITS.maxEntries)
      .map((entry) => redactValue(entry, mode, depth + 1, null));
    if (value.length > limited.length) limited.push(`<entries:length=${value.length}>`);
    return Object.freeze(limited);
  }
  if (!isJsonObject(value)) return "<object-limit>";
  const output: Record<string, JsonValue> = {};
  const objectValue: JsonObject = value;
  const keys: string[] = [];
  for (const keyName of Object.keys(objectValue)) keys.push(keyName);
  sortKeys(keys);
  for (const entryKey of keys.slice(0, PRIVACY_LIMITS.maxEntries)) {
    output[entryKey] = redactValue(objectValue[entryKey] ?? null, mode, depth + 1, entryKey);
  }
  if (keys.length > PRIVACY_LIMITS.maxEntries)
    output["[truncated]"] = `<entries:length=${keys.length}>`;
  return Object.freeze(output);
}

function isJsonArray(value: JsonValue): value is readonly JsonValue[] {
  return Array.isArray(value);
}

function isJsonObject(value: JsonValue): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sortKeys(keys: string[]): void {
  for (let index = 1; index < keys.length; index += 1) {
    const current = keys[index];
    let insertion = index - 1;
    while (insertion >= 0 && keys[insertion] > current) {
      keys[insertion + 1] = keys[insertion];
      insertion -= 1;
    }
    keys[insertion + 1] = current;
  }
}

function sanitizeText(value: string): string {
  let sanitized = "";
  for (const character of value) {
    const codePoint = character.codePointAt(0) ?? 0;
    sanitized +=
      codePoint <= 0x1f || (codePoint >= 0x7f && codePoint <= 0x9f) ? "\uFFFD" : character;
  }
  return sanitized;
}
