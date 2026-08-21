import { normalizeJsonValue, type JsonObject, type JsonValue } from "@sytui/spec";
import {
  MAX_REPLAY_DIFF_LINES,
  MAX_TRACE_ENTRIES,
  SAFE_REPLAY_DIFF_TEXT,
  isJsonArray,
  isJsonObject,
  isSha256,
  isUint64Text,
  sortStrings,
} from "./diagnostics-shared.ts";
import type { ReplayResult } from "./types.ts";

export function formatReplayDiff(expected: ReplayResult, received: ReplayResult): string {
  try {
    const normalizedExpected = normalizeReplayDiffInput(expected);
    const normalizedReceived = normalizeReplayDiffInput(received);
    if (normalizedExpected === null || normalizedReceived === null)
      return "replay diff unavailable";
    return formatNormalizedReplayDiff(normalizedExpected, normalizedReceived);
  } catch {
    return "replay diff unavailable";
  }
}

function normalizeReplayDiffInput(input: unknown): JsonObject | null {
  const normalized = normalizeJsonValue(input);
  return normalized.ok && isJsonObject(normalized.value) ? normalized.value : null;
}

function formatNormalizedReplayDiff(expected: JsonObject, received: JsonObject): string {
  const differences: string[] = [];
  appendReplayDifference(differences, "scenarioHash", expected.scenarioHash, received.scenarioHash);
  appendReplayDifference(differences, "outcome", expected.outcome, received.outcome);
  appendReplayDifference(
    differences,
    "expectedOutcome",
    expected.expectedOutcome,
    received.expectedOutcome,
  );
  appendReplayDifference(
    differences,
    "outcomeMatches",
    expected.outcomeMatches,
    received.outcomeMatches,
  );
  appendReplayDifference(differences, "artifactHash", expected.artifactHash, received.artifactHash);
  appendReplayHashDifferences(differences, expected.hashes, received.hashes);
  appendReplayEventDifferences(differences, expected.events, received.events);
  appendReplayEvidenceDifferences(differences, expected.evidence, received.evidence);
  appendReplayDifference(
    differences,
    "finalVirtualTimeMicros",
    expected.finalVirtualTimeMicros,
    received.finalVirtualTimeMicros,
  );
  appendReplayDifference(
    differences,
    "finalRouteGeneration",
    expected.finalRouteGeneration,
    received.finalRouteGeneration,
  );
  appendReplayViewportDifferences(differences, expected.finalViewport, received.finalViewport);
  appendReplayDifference(differences, "closeReason", expected.closeReason, received.closeReason);
  if (differences.length === 0) return "no replay differences";
  if (differences.length >= MAX_REPLAY_DIFF_LINES) {
    differences[MAX_REPLAY_DIFF_LINES - 1] =
      `replay differences truncated at ${MAX_REPLAY_DIFF_LINES} lines`;
  }
  return differences.join("\n");
}

function appendReplayHashDifferences(
  differences: string[],
  expected: JsonValue | undefined,
  received: JsonValue | undefined,
): void {
  const expectedHashes = isJsonObject(expected) ? expected : null;
  const receivedHashes = isJsonObject(received) ? received : null;
  if (expectedHashes === null || receivedHashes === null) {
    appendReplayDifference(differences, "hashes", expected, received);
    return;
  }
  const hashKeys = ["semanticHash", "cellFrameHash", "transactionHash", "traceHash"] as const;
  for (const key of hashKeys) {
    appendReplayDifference(differences, `hashes.${key}`, expectedHashes[key], receivedHashes[key]);
  }
}

function appendReplayEventDifferences(
  differences: string[],
  expected: JsonValue | undefined,
  received: JsonValue | undefined,
): void {
  if (!isJsonArray(expected) || !isJsonArray(received)) {
    appendReplayDifference(differences, "events", expected, received);
    return;
  }
  appendReplayDifference(differences, "events.length", expected.length, received.length);
  const length = Math.min(expected.length, received.length);
  for (let index = 0; index < length && differences.length < MAX_REPLAY_DIFF_LINES; index += 1) {
    const expectedValue = expected[index];
    const receivedValue = received[index];
    const expectedEvent = isJsonObject(expectedValue) ? expectedValue : null;
    const receivedEvent = isJsonObject(receivedValue) ? receivedValue : null;
    if (expectedEvent === null || receivedEvent === null) {
      appendReplayDifference(differences, `events[${index}]`, expectedValue, receivedValue);
      continue;
    }
    for (const key of [
      "sequence",
      "virtualTimeMicros",
      "kind",
      "status",
      "randomSample",
    ] as const) {
      appendReplayDifference(
        differences,
        `events[${index}].${key}`,
        expectedEvent[key],
        receivedEvent[key],
      );
    }
  }
}

function appendReplayEvidenceDifferences(
  differences: string[],
  expected: JsonValue | undefined,
  received: JsonValue | undefined,
): void {
  if (!isJsonArray(expected) || !isJsonArray(received)) {
    appendReplayDifference(differences, "evidence", expected, received);
    return;
  }
  appendReplayDifference(differences, "evidence.length", expected.length, received.length);
  const length = Math.min(expected.length, received.length);
  for (let index = 0; index < length && differences.length < MAX_REPLAY_DIFF_LINES; index += 1) {
    const expectedValue = expected[index];
    const receivedValue = received[index];
    const expectedEvidence = isJsonObject(expectedValue) ? expectedValue : null;
    const receivedEvidence = isJsonObject(receivedValue) ? receivedValue : null;
    if (expectedEvidence === null || receivedEvidence === null) {
      appendReplayDifference(differences, `evidence[${index}]`, expectedValue, receivedValue);
      continue;
    }
    appendReplayDifference(
      differences,
      `evidence[${index}].class`,
      expectedEvidence.class,
      receivedEvidence.class,
    );
    appendReplayDifference(
      differences,
      `evidence[${index}].status`,
      expectedEvidence.status,
      receivedEvidence.status,
    );
    appendReplayDifference(
      differences,
      `evidence[${index}].hash`,
      expectedEvidence.hash,
      receivedEvidence.hash,
    );
    if (
      isPayloadDiffEvidenceClass(expectedEvidence.class) &&
      expectedEvidence.class === receivedEvidence.class
    ) {
      appendReplayPayloadDifferences(
        differences,
        `evidence[${index}].payload`,
        Object.hasOwn(expectedEvidence, "payload"),
        expectedEvidence.payload ?? null,
        Object.hasOwn(receivedEvidence, "payload"),
        receivedEvidence.payload ?? null,
      );
    }
  }
}

function appendReplayViewportDifferences(
  differences: string[],
  expected: JsonValue | undefined,
  received: JsonValue | undefined,
): void {
  const expectedViewport = isJsonObject(expected) ? expected : null;
  const receivedViewport = isJsonObject(received) ? received : null;
  if (expectedViewport === null || receivedViewport === null) {
    appendReplayDifference(differences, "finalViewport", expected, received);
    return;
  }
  appendReplayDifference(
    differences,
    "finalViewport.columns",
    expectedViewport.columns,
    receivedViewport.columns,
  );
  appendReplayDifference(
    differences,
    "finalViewport.rows",
    expectedViewport.rows,
    receivedViewport.rows,
  );
}

function appendReplayDifference(
  differences: string[],
  label: string,
  expected: unknown,
  received: unknown,
): void {
  if (differences.length >= MAX_REPLAY_DIFF_LINES || expected === received) return;
  differences.push(
    `${label}: expected ${summarizeReplayDifferenceValue(expected)}; received ${summarizeReplayDifferenceValue(received)}`,
  );
}

function appendReplayPayloadDifferences(
  differences: string[],
  path: string,
  expectedPresent: boolean,
  expected: JsonValue,
  receivedPresent: boolean,
  received: JsonValue,
): void {
  if (differences.length >= MAX_REPLAY_DIFF_LINES) return;
  if (!expectedPresent || !receivedPresent) {
    appendReplayPayloadDifference(
      differences,
      path,
      expectedPresent ? expected : undefined,
      receivedPresent ? received : undefined,
    );
    return;
  }
  if (expected === received) return;
  if (expected === null || received === null) {
    appendReplayPayloadDifference(differences, path, expected, received);
    return;
  }
  if (isJsonArray(expected) && isJsonArray(received)) {
    const length = Math.max(expected.length, received.length);
    for (let index = 0; index < length; index += 1) {
      appendReplayPayloadDifferences(
        differences,
        `${path}[${index}]`,
        Object.hasOwn(expected, index),
        expected[index] ?? null,
        Object.hasOwn(received, index),
        received[index] ?? null,
      );
      if (differences.length >= MAX_REPLAY_DIFF_LINES) return;
    }
    return;
  }
  if (isJsonObject(expected) && isJsonObject(received)) {
    const keys = Object.keys(expected).concat(Object.keys(received));
    sortStrings(keys);
    let previous: string | null = null;
    let fieldIndex = 0;
    for (const key of keys) {
      if (key === previous) continue;
      previous = key;
      fieldIndex += 1;
      appendReplayPayloadDifferences(
        differences,
        `${path}.field-${fieldIndex}`,
        Object.hasOwn(expected, key),
        expected[key] ?? null,
        Object.hasOwn(received, key),
        received[key] ?? null,
      );
      if (differences.length >= MAX_REPLAY_DIFF_LINES) return;
    }
    return;
  }
  appendReplayPayloadDifference(differences, path, expected, received);
}

function appendReplayPayloadDifference(
  differences: string[],
  path: string,
  expected: JsonValue | undefined,
  received: JsonValue | undefined,
): void {
  if (differences.length >= MAX_REPLAY_DIFF_LINES || expected === received) return;
  differences.push(
    `${path}: expected ${summarizeReplayPayloadValue(expected)}; received ${summarizeReplayPayloadValue(received)}`,
  );
}

function isPayloadDiffEvidenceClass(value: JsonValue | undefined): boolean {
  return value === "semantic" || value === "cell-frame" || value === "encoder-session";
}

function summarizeReplayDifferenceValue(value: unknown): string {
  if (value === undefined) return "<missing>";
  if (value === null) return "null";
  if (typeof value === "string") {
    return isSafeReplayDiffText(value) ? value : `<text:length=${Math.min(value.length, 512)}>`;
  }
  if (typeof value === "number") return "<number>";
  if (typeof value === "boolean") return "<boolean>";
  if (Array.isArray(value)) return `<array:length=${Math.min(value.length, MAX_TRACE_ENTRIES)}>`;
  return "<object>";
}

function summarizeReplayPayloadValue(value: JsonValue | undefined): string {
  if (value === undefined) return "<missing>";
  if (value === null) return "<payload:null>";
  if (typeof value === "string") return "<payload:text>";
  if (typeof value === "number") return "<payload:number>";
  if (typeof value === "boolean") return "<payload:boolean>";
  if (Array.isArray(value)) return "<payload:array>";
  return "<payload:object>";
}

function isSafeReplayDiffText(value: string): boolean {
  return isUint64Text(value) || isSha256(value) || SAFE_REPLAY_DIFF_TEXT.has(value);
}
