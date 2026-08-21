import type { JsonValue } from "./json.ts";
import {
  asJsonArray,
  asJsonObject,
  crossReferenceIssue,
  internalShapeIssue,
  numberField,
  stringField,
  type ValidationIssue,
  uint64Field,
} from "./validation-shared.ts";

export function validateTraceRecord(value: JsonValue): ValidationIssue | null {
  const trace = asJsonObject(value);
  const attempted = numberField(trace, "bytesAttempted");
  const accepted = numberField(trace, "bytesAccepted");
  if (trace === null || attempted === null || accepted === null) return internalShapeIssue("$");
  return accepted <= attempted
    ? null
    : crossReferenceIssue(
        "$.bytesAccepted",
        "an accepted byte count no greater than attempted bytes",
      );
}

export function validateBenchmarkResult(value: JsonValue): ValidationIssue | null {
  const result = asJsonObject(value);
  const p50 = numberField(result, "p50Micros");
  const p95 = numberField(result, "p95Micros");
  const p99 = numberField(result, "p99Micros");
  const max = numberField(result, "maxMicros");
  const samples = numberField(result, "samples");
  if (
    result === null ||
    p50 === null ||
    p95 === null ||
    p99 === null ||
    max === null ||
    samples === null
  ) {
    return internalShapeIssue("$");
  }
  if (p50 > p95 || p95 > p99 || p99 > max) {
    return crossReferenceIssue("$", "monotonic p50, p95, p99, and maximum measurements");
  }
  if (result.status === "unavailable" && samples !== 0) {
    return crossReferenceIssue("$.samples", "zero samples for an unavailable benchmark");
  }
  return null;
}

export function validateExtensionManifest(value: JsonValue): ValidationIssue | null {
  const manifest = asJsonObject(value);
  const requests = asJsonArray(manifest?.capabilityRequests);
  if (manifest === null || requests === null) return internalShapeIssue("$");
  const identities = new Set<string>();
  for (let index = 0; index < requests.length; index += 1) {
    const request = asJsonObject(requests[index]);
    const capability = stringField(request, "capability");
    const scope = stringField(request, "scope");
    if (capability === null || scope === null)
      return internalShapeIssue(`$.capabilityRequests[${index}]`);
    const identity = `${capability}\u0000${scope}`;
    if (identities.has(identity)) {
      return crossReferenceIssue(
        `$.capabilityRequests[${index}]`,
        "unique capability and scope requests",
      );
    }
    identities.add(identity);
  }
  return null;
}

export function validateTraceGap(value: JsonValue): ValidationIssue | null {
  const gap = asJsonObject(value);
  const from = uint64Field(gap, "fromSequence");
  const to = uint64Field(gap, "toSequence");
  const dropped = numberField(gap, "droppedRecords");
  if (gap === null || from === null || to === null || dropped === null)
    return internalShapeIssue("$");
  if (to < from || BigInt(dropped) !== to - from + 1n) {
    return crossReferenceIssue("$", "an inclusive ordered gap matching the dropped record count");
  }
  return null;
}
