import {
  redactedCauseMetadata,
  serializeCanonicalJson,
  sha256Text,
  type JsonObject,
  type JsonValue,
  type TraceGap,
  type TraceRecord,
} from "@sytui/spec";
import { redactText } from "./privacy.ts";
import { scenarioFailure } from "./errors.ts";
import { EVIDENCE_CLASSES, type ScenarioRunnerResult } from "./types.ts";

const MAX_TRACE_ENTRIES = 2_048;
const MAX_INSPECTOR_QUEUE = 128;
const MAX_INSPECTOR_RESPONSES = 128;
const MAX_REPLAY_DIFF_LINES = 128;
const UINT64_PATTERN = /^(0|[1-9][0-9]{0,19})$/u;
const UINT64_MAX = (1n << 64n) - 1n;
const IDENTIFIER_PATTERN = /^[A-Za-z0-9@][A-Za-z0-9@._:+/-]{0,127}$/u;
const SNAPSHOT_KEYS = Object.freeze(["selectedIndex", "rows", "recordCount", "gapCount"]);
const TRACE_VIEWER_ROW_KEYS = Object.freeze(["kind", "sequence", "label", "detail"]);
const PROFILER_OPTION_KEYS = Object.freeze(["nowMicros", "maxSpans"]);
const INSPECTOR_REQUEST_KEYS = Object.freeze(["requestId", "op", "index"]);
const REPLAY_RESULT_KEYS = Object.freeze([
  "scenarioHash",
  "outcome",
  "expectedOutcome",
  "outcomeMatches",
  "hashes",
  "artifactHash",
  "evidence",
  "events",
  "finalVirtualTimeMicros",
  "finalRouteGeneration",
  "finalViewport",
  "closeReason",
]);
const REPLAY_HASH_KEYS = Object.freeze([
  "semanticHash",
  "cellFrameHash",
  "transactionHash",
  "traceHash",
]);
const REPLAY_EVENT_KEYS = Object.freeze([
  "sequence",
  "virtualTimeMicros",
  "kind",
  "status",
  "randomSample",
]);
const REPLAY_EVIDENCE_KEYS = Object.freeze(["class", "status", "hash", "payload"]);
const REPLAY_VIEWPORT_KEYS = Object.freeze(["columns", "rows"]);
const LIBRARY_TRACE_VIEWERS = new WeakSet<object>();
const SAFE_REPLAY_DIFF_TEXT = new Set<string>([
  "accepted",
  "accessibility",
  "adapter",
  "cancelled",
  "cell-frame",
  "close",
  "closed",
  "completed",
  "desynchronized",
  "emitted",
  "encoder-session",
  "external-result",
  "failed",
  "failure",
  "fault",
  "input",
  "input-parser-pty",
  "normal",
  "output-capacity",
  "resize",
  "route-multiplexer",
  "security",
  "semantic",
  "unavailable",
  "unsupported",
]);

export {
  IDENTIFIER_PATTERN,
  INSPECTOR_REQUEST_KEYS,
  LIBRARY_TRACE_VIEWERS,
  MAX_INSPECTOR_QUEUE,
  MAX_INSPECTOR_RESPONSES,
  MAX_REPLAY_DIFF_LINES,
  MAX_TRACE_ENTRIES,
  PROFILER_OPTION_KEYS,
  REPLAY_EVIDENCE_KEYS,
  REPLAY_EVENT_KEYS,
  REPLAY_HASH_KEYS,
  REPLAY_RESULT_KEYS,
  REPLAY_VIEWPORT_KEYS,
  SAFE_REPLAY_DIFF_TEXT,
  SNAPSHOT_KEYS,
  TRACE_VIEWER_ROW_KEYS,
};

export function diagnosticFailure(
  received: string,
  remedy: string,
  operation: "diagnostics.doctor" | "diagnostics.inspect" | "diagnostics.trace",
): ScenarioRunnerResult<never> {
  return scenarioFailure(
    "SYTUI_DIAGNOSTIC_INVALID",
    "invalid-input",
    ["a bounded deterministic diagnostic input"],
    [received],
    remedy,
    null,
    diagnosticContext(operation),
  );
}

export function parseUint64(value: string): bigint | null {
  if (!UINT64_PATTERN.test(value)) return null;
  try {
    const parsed = BigInt(value);
    return parsed <= UINT64_MAX ? parsed : null;
  } catch {
    return null;
  }
}

export function hashJson(value: JsonValue): string {
  return sha256Text(serializeCanonicalJson(value));
}

export function isBoundedInteger(value: number, minimum: number, maximum: number): boolean {
  return Number.isSafeInteger(value) && value >= minimum && value <= maximum;
}

export function isTraceRecord(value: unknown): value is TraceRecord {
  return (
    isRecord(value) &&
    typeof value.sequence === "string" &&
    typeof value.direction === "string" &&
    typeof value.phase === "string" &&
    typeof value.eventKind === "string" &&
    typeof value.boundary === "string" &&
    typeof value.result === "string"
  );
}

export function isTraceGap(value: unknown): value is TraceGap {
  return (
    isRecord(value) &&
    typeof value.fromSequence === "string" &&
    typeof value.toSequence === "string" &&
    typeof value.droppedRecords === "number" &&
    typeof value.reason === "string"
  );
}

export function diagnosticContext(
  operation: "diagnostics.doctor" | "diagnostics.inspect" | "diagnostics.trace",
  cause?: unknown,
  correlationId: string | null = null,
) {
  return {
    operation,
    contractId: "traces" as const,
    contractRevision: "0.2" as const,
    correlationId,
    cause: cause === undefined ? null : redactedCauseMetadata(cause),
  };
}

export function isPromiseLike(value: unknown): value is PromiseLike<void> {
  return (
    typeof value === "object" &&
    value !== null &&
    "then" in value &&
    typeof value.then === "function"
  );
}

export function hasExactKeys(
  value: Readonly<Record<string, unknown>>,
  expected: readonly string[],
): boolean {
  const keys = Object.keys(value);
  return keys.length === expected.length && keys.every((key) => expected.includes(key));
}

export function isSafeViewerText(value: string): boolean {
  if (value.length > 512) return false;
  for (const character of value) {
    const codePoint = character.codePointAt(0) ?? 0;
    if (
      codePoint <= 0x1f ||
      (codePoint >= 0x7f && codePoint <= 0x9f) ||
      (codePoint >= 0x202a && codePoint <= 0x202e) ||
      (codePoint >= 0x2066 && codePoint <= 0x2069)
    ) {
      return false;
    }
  }
  return true;
}

export function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isJsonArray(value: unknown): value is readonly JsonValue[] {
  return Array.isArray(value);
}

export function sortStrings(values: string[]): void {
  for (let index = 1; index < values.length; index += 1) {
    const current = values[index];
    if (current === undefined) continue;
    let insertion = index - 1;
    while (insertion >= 0 && (values[insertion] ?? "") > current) {
      values[insertion + 1] = values[insertion] ?? "";
      insertion -= 1;
    }
    values[insertion + 1] = current;
  }
}

export function isObject(value: unknown): value is object {
  return typeof value === "object" && value !== null;
}

export function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return isObject(value) && !Array.isArray(value);
}

export function copyClosedDataRecord(
  input: unknown,
  allowedKeys: readonly string[],
): Readonly<Record<string, unknown>> | null {
  if (!isRecord(input)) return null;
  try {
    const prototype = Reflect.getPrototypeOf(input);
    if (prototype !== Object.prototype && prototype !== null) return null;
    const descriptors = Object.getOwnPropertyDescriptors(input);
    const output: Record<string, unknown> = {};
    Object.setPrototypeOf(output, null);
    for (const key of Reflect.ownKeys(descriptors)) {
      if (typeof key !== "string" || !allowedKeys.includes(key)) return null;
      const descriptorEntry = Object.getOwnPropertyDescriptor(descriptors, key);
      const descriptor: unknown =
        descriptorEntry !== undefined && "value" in descriptorEntry ? descriptorEntry.value : null;
      if (
        !isRecord(descriptor) ||
        !descriptor.enumerable ||
        !Object.hasOwn(descriptor, "value") ||
        descriptor.get !== undefined ||
        descriptor.set !== undefined
      ) {
        return null;
      }
      Object.defineProperty(output, key, {
        configurable: false,
        enumerable: true,
        value: descriptor.value,
        writable: false,
      });
    }
    return Object.freeze(output);
  } catch {
    return null;
  }
}

export function isSafeInspectorRequestId(value: string): boolean {
  return (
    IDENTIFIER_PATTERN.test(value) && isSafeViewerText(value) && redactText(value, "full") === value
  );
}

export function isSha256(value: JsonValue): value is string {
  return typeof value === "string" && /^[a-f0-9]{64}$/u.test(value);
}

export function isUint64Text(value: JsonValue): value is string {
  return typeof value === "string" && parseUint64(value) !== null;
}

export { EVIDENCE_CLASSES };
export type { JsonValue, TraceGap, TraceRecord };
