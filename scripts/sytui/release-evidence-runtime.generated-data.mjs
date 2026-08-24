// @generated data release evidence runtime receipt bindings

import {
  RELEASE_EVIDENCE_NODE_RUNTIMES,
  RELEASE_EVIDENCE_ROSTER_COVERAGE,
} from "./release-evidence-roster.generated-data.mjs";

const SHA256_PATTERN = /^[a-f0-9]{64}$/u;

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function requireRecord(value, label) {
  if (!isRecord(value)) throw new Error(`${label} must be an object`);
  return value;
}

function requireDigest(value, label) {
  if (typeof value !== "string" || !SHA256_PATTERN.test(value)) {
    throw new Error(`${label} must be a SHA-256 digest`);
  }
  return value;
}

function sortedIds(value) {
  return [...value].toSorted((left, right) => left.localeCompare(right));
}

function expectedIds(runtime) {
  const ids = RELEASE_EVIDENCE_ROSTER_COVERAGE[runtime];
  if (ids === undefined) throw new Error(`release evidence roster has no runtime ${runtime}`);
  return ids;
}

export function validateRuntimeReceiptCoverage(entry, runtime) {
  if (!RELEASE_EVIDENCE_NODE_RUNTIMES.includes(runtime)) {
    throw new Error(`release evidence roster has no runtime ${runtime}`);
  }
  const receiptDigests = requireRecord(
    entry.receiptDigests,
    `route evidence report.coverage.${runtime}.receiptDigests`,
  );
  const ids = Object.keys(receiptDigests);
  if (entry.status === "enabled") {
    if (sortedIds(ids).join("\n") !== sortedIds(expectedIds(runtime)).join("\n")) {
      throw new Error(
        `route evidence report coverage ${runtime} receipt digests do not cover the exact runtime roster`,
      );
    }
  } else if (ids.length !== 0) {
    throw new Error(
      `route evidence report coverage ${runtime} disabled runtime has receipt digests`,
    );
  }
  return new Map(
    ids.map((caseId) => [
      caseId,
      requireDigest(
        receiptDigests[caseId],
        `route evidence report.coverage.${runtime}.receiptDigests.${caseId}`,
      ),
    ]),
  );
}

export function collectRuntimeReceiptBindings(report) {
  const bindings = [];
  const seenDigests = new Map();
  for (const runtime of RELEASE_EVIDENCE_NODE_RUNTIMES) {
    const entry = requireRecord(
      report.coverage?.[runtime],
      `route evidence report.coverage.${runtime}`,
    );
    if (entry.status !== "enabled") {
      throw new Error(`route admission runtime coverage ${runtime} is disabled`);
    }
    for (const [caseId, receiptDigest] of validateRuntimeReceiptCoverage(entry, runtime)) {
      const previous = seenDigests.get(receiptDigest);
      if (previous !== undefined) {
        throw new Error(
          `route evidence runtime receipt digest is reused by ${previous.runtime}/${previous.caseId} and ${runtime}/${caseId}`,
        );
      }
      seenDigests.set(receiptDigest, { runtime, caseId });
      bindings.push({ runtime, caseId, receiptDigest });
    }
  }
  return bindings;
}

export function validateRuntimeReceiptUniqueness(coverage) {
  const owners = new Map();
  for (const runtime of RELEASE_EVIDENCE_NODE_RUNTIMES) {
    const entry = requireRecord(coverage[runtime], `route evidence report.coverage.${runtime}`);
    for (const [caseId, digest] of validateRuntimeReceiptCoverage(entry, runtime)) {
      const previous = owners.get(digest);
      if (previous !== undefined) {
        throw new Error(
          `route evidence runtime receipt digest is reused by ${previous.runtime}/${previous.caseId} and ${runtime}/${caseId}`,
        );
      }
      owners.set(digest, { runtime, caseId });
    }
  }
}

export function validateRuntimeReceiptAdmission(admission, report) {
  const expected = collectRuntimeReceiptBindings(report);
  if (
    !Array.isArray(admission.runtimeReceipts) ||
    admission.runtimeReceipts.length !== expected.length
  ) {
    throw new Error("route admission runtime receipt matrix is incomplete");
  }
  const expectedByKey = new Map(
    expected.map((item) => [`${item.runtime}\u0000${item.caseId}`, item.receiptDigest]),
  );
  const admittedKeys = new Set();
  const admittedDigests = new Map();
  for (const [index, candidate] of admission.runtimeReceipts.entries()) {
    const item = requireRecord(candidate, `route admission runtimeReceipts[${index}]`);
    const fields = ["runtime", "caseId", "receiptDigest"];
    for (const key of Object.keys(item)) {
      if (!fields.includes(key)) {
        throw new Error(`route admission runtimeReceipts[${index}] has an unknown field ${key}`);
      }
    }
    for (const field of fields) {
      if (!Object.hasOwn(item, field)) {
        throw new Error(`route admission runtimeReceipts[${index}].${field} is required`);
      }
    }
    if (typeof item.runtime !== "string" || item.runtime.length === 0) {
      throw new Error(
        `route admission runtimeReceipts[${index}].runtime must be a non-empty string`,
      );
    }
    if (typeof item.caseId !== "string" || item.caseId.length === 0) {
      throw new Error(
        `route admission runtimeReceipts[${index}].caseId must be a non-empty string`,
      );
    }
    const receiptDigest = requireDigest(
      item.receiptDigest,
      `route admission runtimeReceipts[${index}].receiptDigest`,
    );
    const key = `${item.runtime}\u0000${item.caseId}`;
    if (admittedKeys.has(key)) throw new Error(`route admission repeats runtime receipt ${key}`);
    const expectedDigest = expectedByKey.get(key);
    if (expectedDigest === undefined || expectedDigest !== receiptDigest) {
      throw new Error(
        `route admission runtime receipt binding is stale for ${item.runtime}/${item.caseId}`,
      );
    }
    const previous = admittedDigests.get(receiptDigest);
    if (previous !== undefined) {
      throw new Error(
        `route admission runtime receipt digest is reused by ${previous.runtime}/${previous.caseId} and ${item.runtime}/${item.caseId}`,
      );
    }
    admittedKeys.add(key);
    admittedDigests.set(receiptDigest, { runtime: item.runtime, caseId: item.caseId });
  }
  if (admittedKeys.size !== expectedByKey.size) {
    throw new Error(
      "route admission runtime receipt matrix does not cover the exact runtime roster",
    );
  }
}
