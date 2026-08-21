import { serializeCanonicalJson, type JsonObject, type JsonValue } from "./json.ts";
import {
  asJsonArray,
  asJsonObject,
  base64ByteLength,
  crossReferenceIssue,
  internalShapeIssue,
  numberField,
  resourceIssue,
  stringField,
  type ValidationIssue,
} from "./validation-shared.ts";

export function validateTerminalTransaction(value: JsonValue): ValidationIssue | null {
  const transaction = asJsonObject(value);
  if (transaction === null) return internalShapeIssue("$");
  const encoded = stringField(transaction, "encodedBase64");
  const boundaries = asJsonArray(transaction.writeBoundaries);
  const operations = asJsonArray(transaction.operations);
  const accepted = numberField(transaction, "acceptedByteOffset");
  const profile = asJsonObject(transaction.resourceProfile);
  const messageBytes = numberField(profile, "messageBytes");
  const outputBytes = numberField(profile, "outputBytes");
  const operationLimit = numberField(profile, "terminalOperations");
  const boundaryLimit = numberField(profile, "writeBoundaries");
  if (
    encoded === null ||
    boundaries === null ||
    operations === null ||
    accepted === null ||
    profile === null ||
    messageBytes === null ||
    outputBytes === null ||
    operationLimit === null ||
    boundaryLimit === null
  ) {
    return internalShapeIssue("$");
  }
  const byteLength = base64ByteLength(encoded);
  if (byteLength === null || accepted > byteLength) {
    return crossReferenceIssue("$.acceptedByteOffset", "an accepted offset within encoded bytes");
  }
  if (byteLength > outputBytes) {
    return resourceIssue(
      "$.encodedBase64",
      `encoded output no larger than the resource profile outputBytes limit ${outputBytes}`,
    );
  }
  if (operations.length > operationLimit) {
    return resourceIssue(
      "$.operations",
      `an operation count no larger than the terminalOperations limit ${operationLimit}`,
    );
  }
  if (boundaries.length > boundaryLimit) {
    return resourceIssue(
      "$.writeBoundaries",
      `a write-boundary count no larger than the writeBoundaries limit ${boundaryLimit}`,
    );
  }
  const canonicalMessageBytes = Buffer.byteLength(serializeCanonicalJson(value), "utf8");
  if (canonicalMessageBytes > messageBytes) {
    return resourceIssue(
      "$",
      `a canonical transaction no larger than the resource profile messageBytes limit ${messageBytes}`,
    );
  }
  let previousBoundary = 0;
  for (let index = 0; index < boundaries.length; index += 1) {
    const boundary = boundaries[index];
    if (typeof boundary !== "number" || boundary <= previousBoundary || boundary > byteLength) {
      return crossReferenceIssue(
        `$.writeBoundaries[${index}]`,
        "strictly increasing byte boundaries",
      );
    }
    previousBoundary = boundary;
  }
  if (
    (byteLength === 0 && boundaries.length !== 0) ||
    (byteLength > 0 && previousBoundary !== byteLength)
  ) {
    return crossReferenceIssue("$.writeBoundaries", "a final boundary at the encoded byte length");
  }
  const route = asJsonObject(transaction.routeEvidence);
  const routeGeneration = stringField(route, "routeGeneration");
  const capabilityIssue = validateCapabilitySnapshot(
    transaction.capabilitySnapshot,
    routeGeneration,
  );
  if (capabilityIssue !== null) return capabilityIssue;
  const leases = asJsonArray(transaction.modeLeases);
  if (leases === null) return internalShapeIssue("$.modeLeases");
  const modes = new Set<string>();
  for (let index = 0; index < leases.length; index += 1) {
    const lease = asJsonObject(leases[index]);
    const mode = stringField(lease, "mode");
    if (mode === null || modes.has(mode)) {
      return crossReferenceIssue(
        `$.modeLeases[${index}].mode`,
        "one lease record per terminal mode",
      );
    }
    modes.add(mode);
    const leaseIssue = validateModeLease(leases[index] ?? null);
    if (leaseIssue !== null) return leaseIssue;
  }
  const stateIssue = validateTransactionState(transaction, accepted, byteLength);
  if (stateIssue !== null) return stateIssue;
  return null;
}

export function validateTransactionState(
  transaction: JsonObject,
  accepted: number,
  byteLength: number,
): ValidationIssue | null {
  const writerState = stringField(transaction, "writerState");
  const outcome = stringField(transaction, "outcome");
  const recoveryState = stringField(transaction, "recoveryState");
  if (writerState === null || outcome === null || recoveryState === null) {
    return internalShapeIssue("$.writerState");
  }
  const expected = transactionStateExpectation(writerState);
  if (
    expected === null ||
    outcome !== expected.outcome ||
    (recoveryState !== expected.recovery &&
      !(expected.allowsRestored === true && recoveryState === "restored"))
  ) {
    return crossReferenceIssue(
      "$.writerState",
      "writer, outcome, and recovery states from one declared transaction phase",
    );
  }
  if (writerState === "writerAccepted" && accepted !== byteLength) {
    return crossReferenceIssue(
      "$.acceptedByteOffset",
      "full-byte acceptance only for a completed writer",
    );
  }
  if (writerState === "idle" && accepted !== 0) {
    return crossReferenceIssue(
      "$.acceptedByteOffset",
      "zero accepted bytes while the writer is idle",
    );
  }
  if (writerState !== "writerAccepted" && byteLength > 0 && accepted >= byteLength) {
    return crossReferenceIssue(
      "$.acceptedByteOffset",
      "a partial accepted-byte offset until writer acceptance completes",
    );
  }
  return null;
}

export function transactionStateExpectation(
  writerState: string,
): Readonly<{ outcome: string; recovery: string; allowsRestored?: true }> | null {
  switch (writerState) {
    case "desynchronized":
      return { outcome: "desynchronized", recovery: "full-frame-required" };
    case "failed":
      return { outcome: "failed", recovery: "none" };
    case "idle":
    case "writing":
      return { outcome: "pending", recovery: "none" };
    case "recovering":
      return { outcome: "pending", recovery: "reconciling" };
    case "writerAccepted":
      return { outcome: "completed", recovery: "none", allowsRestored: true };
    default:
      return null;
  }
}

export function validateCapabilitySnapshot(
  value: JsonValue | undefined,
  expectedGeneration: string | null,
): ValidationIssue | null {
  const snapshot = asJsonObject(value);
  const generation = stringField(snapshot, "routeGeneration");
  const evidence = asJsonArray(snapshot?.evidence);
  if (snapshot === null || generation === null || evidence === null)
    return internalShapeIssue("$.capabilitySnapshot");
  if (expectedGeneration !== null && generation !== expectedGeneration) {
    return crossReferenceIssue(
      "$.capabilitySnapshot.routeGeneration",
      "the current route generation",
    );
  }
  const features = new Set<string>();
  for (let index = 0; index < evidence.length; index += 1) {
    const record = asJsonObject(evidence[index]);
    const feature = stringField(record, "feature");
    const recordGeneration = stringField(record, "routeGeneration");
    if (feature === null || recordGeneration !== generation || features.has(feature)) {
      return crossReferenceIssue(
        `$.capabilitySnapshot.evidence[${index}]`,
        "unique feature evidence from the current route generation",
      );
    }
    features.add(feature);
  }
  return null;
}

export function validateModeLease(value: JsonValue): ValidationIssue | null {
  const lease = asJsonObject(value);
  const count = numberField(lease, "count");
  if (lease === null || count === null) return internalShapeIssue("$.modeLease");
  if ((lease.state === "released" && count !== 0) || (lease.state === "acquired" && count === 0)) {
    return crossReferenceIssue("$.modeLease.count", "a lease count consistent with its state");
  }
  return null;
}
