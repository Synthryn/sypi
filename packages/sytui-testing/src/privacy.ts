import type { JsonObject, JsonValue } from "@sytui/spec";

export type PrivacyMode = "redacted" | "full";

export const PRIVACY_LIMITS = Object.freeze({
  maxDepth: 8,
  maxEntries: 64,
  maxStringLength: 256,
  maxViewportDimension: 1_000_000,
  maxOutputCapacityBytes: 16 * 1024 * 1024,
});

const SECRET_KEY_PATTERN =
  /(?:api[-_]?key|access[-_]?token|auth[-_]?token|credential|password|passwd|private[-_]?key|secret|session[-_]?token)/iu;
const SECRET_VALUE_PATTERN =
  /\b(?:bearer\s+[A-Za-z0-9._~+/=-]{4,}|(?:gh[oprsu]|github_pat|glpat|npm|pk|rk|sk|xox[baprs])[-_][A-Za-z0-9_-]{4,}|AKIA[0-9A-Z]{16})\b/iu;
const SAFE_REDACTED_KEY_NAMES = new Set<string>([
  "class",
  "columns",
  "conflict",
  "eventKind",
  "kind",
  "outputCapacityBytes",
  "outcomeMatches",
  "rows",
  "routeGeneration",
  "sequence",
  "status",
]);
const SAFE_EVIDENCE_CLASSES = new Set<string>([
  "accessibility",
  "adapter",
  "cell-frame",
  "encoder-session",
  "input-parser-pty",
  "pixel-physical",
  "route-multiplexer",
  "security",
  "semantic",
]);
const SAFE_EVENT_KINDS = new Set<string>([
  "close",
  "external-result",
  "fault",
  "input",
  "output-capacity",
  "resize",
]);
const SAFE_STATUSES = new Set<string>([
  "accepted",
  "cancelled",
  "emitted",
  "failed",
  "unavailable",
  "unsupported",
]);
const UINT64_TEXT_PATTERN = /^(0|[1-9][0-9]{0,19})$/u;
const UINT64_MAX = (1n << 64n) - 1n;

export function isPrivacyMode(value: unknown): value is PrivacyMode {
  return value === "redacted" || value === "full";
}

export function redactJsonValue(value: JsonValue, mode: PrivacyMode = "redacted"): JsonValue {
  try {
    return redactValue(value, coercePrivacyMode(mode), 0, null);
  } catch {
    return "<invalid-value>";
  }
}

export function redactText(value: string, mode: PrivacyMode = "redacted"): string {
  const sanitized = sanitizeText(value);
  if (SECRET_VALUE_PATTERN.test(sanitized)) return "<redacted>";
  if (coercePrivacyMode(mode) === "redacted") return `<text:length=${sanitized.length}>`;
  if (sanitized.length <= PRIVACY_LIMITS.maxStringLength) return sanitized;
  return `<text:length=${sanitized.length}>`;
}

function redactValue(
  value: JsonValue,
  mode: PrivacyMode,
  depth: number,
  key: string | null,
): JsonValue {
  if (key !== null && SECRET_KEY_PATTERN.test(key)) return "<redacted>";
  if (typeof value === "string") return redactString(value, mode, key);
  if (value === null || mode === "full") return value;
  if (typeof value === "number") return isSafeRedactedNumber(key, value) ? value : "<redacted>";
  if (typeof value === "boolean") return isSafeRedactedBoolean(key) ? value : "<redacted>";
  if (depth >= PRIVACY_LIMITS.maxDepth) return "<depth-limit>";
  if (isJsonArray(value)) return redactArray(value, mode, depth);
  return redactObject(value, mode, depth);
}

function redactString(value: string, mode: PrivacyMode, key: string | null): string {
  const sanitized = sanitizeText(value);
  if (SECRET_VALUE_PATTERN.test(sanitized)) return "<redacted>";
  if (mode === "redacted" && !isSafeRedactedText(key, sanitized)) {
    return `<text:length=${sanitized.length}>`;
  }
  if (sanitized.length <= PRIVACY_LIMITS.maxStringLength) return sanitized;
  return `<text:length=${sanitized.length}>`;
}

function isSafeRedactedText(key: string | null, value: string): boolean {
  if (key === "class") return SAFE_EVIDENCE_CLASSES.has(value);
  if (key === "kind") return SAFE_EVENT_KINDS.has(value);
  if (key === "sequence" || key === "routeGeneration") return isUint64Text(value);
  if (key === "status") return SAFE_STATUSES.has(value);
  return false;
}

function isSafeRedactedNumber(key: string | null, value: number): boolean {
  if (!Number.isSafeInteger(value) || value < 0) return false;
  if (key === "columns" || key === "rows") return value <= PRIVACY_LIMITS.maxViewportDimension;
  return key === "outputCapacityBytes" && value <= PRIVACY_LIMITS.maxOutputCapacityBytes;
}

function isSafeRedactedBoolean(key: string | null): boolean {
  return key === "conflict" || key === "outcomeMatches";
}

function isUint64Text(value: string): boolean {
  if (!UINT64_TEXT_PATTERN.test(value)) return false;
  try {
    return BigInt(value) <= UINT64_MAX;
  } catch {
    return false;
  }
}

function redactArray(value: readonly JsonValue[], mode: PrivacyMode, depth: number): JsonValue {
  const limited: JsonValue[] = [];
  const length = value.length;
  for (let index = 0; index < Math.min(length, PRIVACY_LIMITS.maxEntries); index += 1) {
    limited.push(redactValue(value[index] ?? null, mode, depth + 1, null));
  }
  if (length > limited.length) limited.push(`<entries:length=${length}>`);
  return Object.freeze(limited);
}

function redactObject(value: JsonObject, mode: PrivacyMode, depth: number): JsonValue {
  const output: Record<string, JsonValue> = {};
  Object.setPrototypeOf(output, null);
  const keys = Object.keys(value);
  sortKeys(keys);
  const limitedKeys = keys.slice(0, PRIVACY_LIMITS.maxEntries);
  for (let index = 0; index < limitedKeys.length; index += 1) {
    const entryKey = limitedKeys[index];
    if (entryKey === undefined) continue;
    const outputKey = SAFE_REDACTED_KEY_NAMES.has(entryKey) ? entryKey : `field-${index + 1}`;
    Object.defineProperty(output, outputKey, {
      configurable: false,
      enumerable: true,
      value: redactValue(value[entryKey] ?? null, mode, depth + 1, entryKey),
      writable: false,
    });
  }
  if (keys.length > limitedKeys.length) {
    Object.defineProperty(output, "truncated", {
      configurable: false,
      enumerable: true,
      value: `<entries:length=${keys.length}>`,
      writable: false,
    });
  }
  return Object.freeze(output);
}

function coercePrivacyMode(value: unknown): PrivacyMode {
  return value === "full" ? "full" : "redacted";
}

function isJsonArray(value: JsonValue): value is readonly JsonValue[] {
  return Array.isArray(value);
}

function sortKeys(keys: string[]): void {
  for (let index = 1; index < keys.length; index += 1) {
    const current = keys[index];
    if (current === undefined) continue;
    let insertion = index - 1;
    while (insertion >= 0 && (keys[insertion] ?? "") > current) {
      keys[insertion + 1] = keys[insertion] ?? "";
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
      codePoint <= 0x1f ||
      (codePoint >= 0x7f && codePoint <= 0x9f) ||
      (codePoint >= 0x202a && codePoint <= 0x202e) ||
      (codePoint >= 0x2066 && codePoint <= 0x2069)
        ? "\uFFFD"
        : character;
  }
  return sanitized;
}
