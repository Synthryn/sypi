import { normalizeJsonValue, type JsonObject, type JsonValue } from "@sytui/spec";

import { scenarioFailure, scenarioSuccess } from "./errors.ts";
import type {
  HashComparison,
  ReplayHashes,
  ScenarioRunnerResult,
  StructuralDifference,
  StructuralDiffResult,
} from "./types.ts";

const MAX_DIFFERENCES = 256;

export function compareReplayHashes(
  expected: ReplayHashes,
  received: ReplayHashes,
): HashComparison {
  const differences: StructuralDifference[] = [];
  compareValue(expected.semanticHash, received.semanticHash, ".semanticHash", differences);
  compareValue(expected.cellFrameHash, received.cellFrameHash, ".cellFrameHash", differences);
  compareValue(expected.transactionHash, received.transactionHash, ".transactionHash", differences);
  compareValue(expected.traceHash, received.traceHash, ".traceHash", differences);
  return Object.freeze({
    equal: differences.length === 0,
    differences: Object.freeze(differences),
  });
}

export function structuralDiff(expected: JsonValue, received: JsonValue): StructuralDiffResult {
  const differences: StructuralDifference[] = [];
  visit(expected, received, "$", differences);
  return Object.freeze({
    equal: differences.length === 0,
    differences: Object.freeze(differences),
  });
}

export function structuralDiffUnknown(
  expected: unknown,
  received: unknown,
): ScenarioRunnerResult<StructuralDiffResult> {
  const normalizedExpected = normalizeJsonValue(expected);
  if (!normalizedExpected.ok) {
    return scenarioFailure(
      "SYTUI_SCENARIO_INVALID",
      "invalid-input",
      ["a JSON-compatible expected value"],
      ["non-JSON expected value"],
      "provide a JSON-compatible expected artifact",
      normalizedExpected.error.code,
    );
  }
  const normalizedReceived = normalizeJsonValue(received);
  if (!normalizedReceived.ok) {
    return scenarioFailure(
      "SYTUI_SCENARIO_INVALID",
      "invalid-input",
      ["a JSON-compatible received value"],
      ["non-JSON received value"],
      "provide a JSON-compatible received artifact",
      normalizedReceived.error.code,
    );
  }
  return scenarioSuccess(structuralDiff(normalizedExpected.value, normalizedReceived.value));
}

export function formatStructuralDiff(result: StructuralDiffResult): string {
  if (result.equal) return "no differences";
  return result.differences
    .map(
      (difference) =>
        `${difference.kind} ${difference.path}: expected ${formatDifferenceValue(difference.expectedPresent, difference.expected)}; received ${formatDifferenceValue(difference.receivedPresent, difference.received)}`,
    )
    .join("\n");
}

function compareValue(
  expected: string | null,
  received: string | null,
  path: string,
  differences: StructuralDifference[],
): void {
  if (expected === received) return;
  differences.push({
    path,
    kind: "changed",
    expectedPresent: true,
    receivedPresent: true,
    expected: expected === null ? "null" : expected,
    received: received === null ? "null" : received,
  });
}

function visit(
  expected: JsonValue,
  received: JsonValue,
  path: string,
  differences: StructuralDifference[],
): void {
  if (differences.length >= MAX_DIFFERENCES) return;
  if (typeof expected !== typeof received || isJsonArray(expected) !== isJsonArray(received)) {
    pushChanged(path, expected, received, differences);
    return;
  }
  if (isJsonArray(expected) && isJsonArray(received)) {
    const length = Math.max(expected.length, received.length);
    for (let index = 0; index < length && differences.length < MAX_DIFFERENCES; index += 1) {
      const expectedValue = expected[index];
      const receivedValue = received[index];
      if (expectedValue === undefined) {
        pushDifference(`${path}[${index}]`, "added", undefined, receivedValue, differences);
      } else if (receivedValue === undefined) {
        pushDifference(`${path}[${index}]`, "removed", expectedValue, undefined, differences);
      } else {
        visit(expectedValue, receivedValue, `${path}[${index}]`, differences);
      }
    }
    return;
  }
  if (isObject(expected) && isObject(received)) {
    const keys: string[] = [];
    appendKeys(Object.keys(expected), keys);
    appendKeys(Object.keys(received), keys);
    sortKeys(keys);
    for (const key of keys) {
      if (differences.length >= MAX_DIFFERENCES) return;
      const expectedValue = expected[key];
      const receivedValue = received[key];
      if (expectedValue === undefined) {
        pushDifference(`${path}.${key}`, "added", undefined, receivedValue, differences);
      } else if (receivedValue === undefined) {
        pushDifference(`${path}.${key}`, "removed", expectedValue, undefined, differences);
      } else {
        visit(expectedValue, receivedValue, `${path}.${key}`, differences);
      }
    }
    return;
  }
  if (expected !== received) pushChanged(path, expected, received, differences);
}

function pushChanged(
  path: string,
  expected: JsonValue,
  received: JsonValue,
  differences: StructuralDifference[],
): void {
  pushDifference(path, "changed", expected, received, differences);
}

function pushDifference(
  path: string,
  kind: StructuralDifference["kind"],
  expected: JsonValue | undefined,
  received: JsonValue | undefined,
  differences: StructuralDifference[],
): void {
  if (differences.length >= MAX_DIFFERENCES) return;
  differences.push({
    path,
    kind,
    expectedPresent: expected !== undefined,
    receivedPresent: received !== undefined,
    expected: expected === undefined ? null : summarize(expected),
    received: received === undefined ? null : summarize(received),
  });
}

function formatDifferenceValue(present: boolean, value: string | null): string {
  return present ? (value ?? "<unknown>") : "<missing>";
}

function summarize(value: JsonValue): string {
  if (typeof value === "string") return `<string:length=${value.length}>`;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (value === null) return "null";
  if (Array.isArray(value)) return `<array:length=${value.length}>`;
  return `<object:keys=${Object.keys(value).length}>`;
}

function isObject(value: JsonValue): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isJsonArray(value: JsonValue): value is readonly JsonValue[] {
  return Array.isArray(value);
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

function appendKeys(source: readonly string[], target: string[]): void {
  for (const key of source) {
    if (target.length >= MAX_DIFFERENCES) return;
    if (!target.includes(key)) target.push(key);
  }
}
