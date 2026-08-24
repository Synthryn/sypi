import {
  RELEASE_CANDIDATE_RECEIPT_SCHEMA_VERSION,
  canonicalJson,
  digestText,
  sameJson,
} from "./release-candidate-pack-support.mjs";
import { validateConsumerTakeoverCoverage } from "./release-candidate-pack-consumer-harness.mjs";
const REQUIRED_CONSUMER_SOAK_WORKLOADS = Object.freeze([
  "packed-create-app",
  "packed-run-app",
  "streaming-virtualized",
  "content-editor",
]);
const REQUIRED_CONSUMER_SOAK_COVERAGE = Object.freeze([
  "diff",
  "editor",
  "event-queue",
  "markdown",
  "packed-createApp",
  "packed-runApp",
  "raw-pointer-bytes",
  "recovery",
  "resize-events",
  "serialized-writes",
  "streaming",
  "teardown",
  "virtualized",
]);
export function packageDigestMap(artifact) {
  if (!Array.isArray(artifact?.packages)) {
    throw new Error("release candidate package records are required for receipt binding");
  }
  return Object.fromEntries(
    artifact.packages
      .map((record) => [record.name, record.tarball?.sha256])
      .toSorted(([left], [right]) => left.localeCompare(right)),
  );
}

export function buildReleaseCandidateReceipt({ artifact, consumer }) {
  const expectedArtifactDigest = digestText(canonicalJson(artifact));
  if (consumer?.artifactDigest !== expectedArtifactDigest) {
    throw new Error("release candidate consumer receipt is stale for the artifact");
  }
  if (!sameJson(consumer.packageDigests, packageDigestMap(artifact))) {
    throw new Error("release candidate consumer receipt package digests are stale");
  }
  if (!sameJson(consumer.spec, artifact.spec)) {
    throw new Error("release candidate consumer receipt spec binding is stale");
  }
  if (consumer?.status !== "passed") {
    throw new Error("release candidate consumer did not produce a passing receipt");
  }
  if (consumer.integratedSoak?.status !== "passed") {
    throw new Error("release candidate integrated soak did not produce a passing receipt");
  }
  validateConsumerTakeoverCoverage(consumer.takeover);
  const unsigned = {
    schemaVersion: RELEASE_CANDIDATE_RECEIPT_SCHEMA_VERSION,
    artifactDigest: expectedArtifactDigest,
    packageDigests: packageDigestMap(artifact),
    spec: artifact.spec,
    consumer: {
      packageCount: consumer.packageCount,
      status: consumer.status,
      takeover: consumer.takeover,
    },
    integratedSoak: {
      coverage: consumer.integratedSoak.coverage,
      reportHash: consumer.integratedSoak.reportHash,
      status: consumer.integratedSoak.status,
      trusted: consumer.integratedSoak.trusted,
      workloads: consumer.integratedSoak.workloads,
    },
    status: "passed",
    limitations: Object.freeze([
      "consumer and integrated soak evidence is local and unsigned",
      "physical-route and dedicated-performance admission remain external release gates",
    ]),
  };
  return Object.freeze({ ...unsigned, receiptHash: digestText(canonicalJson(unsigned)) });
}

function validateReceiptBinding(receipt, artifact, expectedArtifactDigest) {
  if (receipt.artifactDigest !== expectedArtifactDigest) {
    throw new Error("release candidate consumer receipt is stale for the artifact");
  }
  if (!sameJson(receipt.packageDigests, packageDigestMap(artifact))) {
    throw new Error("release candidate consumer receipt package digests are stale");
  }
  if (!sameJson(receipt.spec, artifact.spec)) {
    throw new Error("release candidate consumer receipt spec binding is stale");
  }
  if (receipt.status !== "passed" || receipt.consumer?.status !== "passed") {
    throw new Error("release candidate consumer receipt did not pass");
  }
}

export function validateReleaseCandidateReceipt(receipt, artifact) {
  if (receipt === null || typeof receipt !== "object") {
    throw new Error("release candidate consumer receipt is required");
  }
  const expectedArtifactDigest = digestText(canonicalJson(artifact));
  if (receipt.schemaVersion !== RELEASE_CANDIDATE_RECEIPT_SCHEMA_VERSION) {
    throw new Error("release candidate consumer receipt schema version is unsupported");
  }
  validateReceiptBinding(receipt, artifact, expectedArtifactDigest);
  if (receipt.consumer.packageCount !== artifact.packageNames.length) {
    throw new Error("release candidate consumer takeover coverage is incomplete");
  }
  validateConsumerTakeoverCoverage(receipt.consumer.takeover);
  if (receipt.integratedSoak?.status !== "passed") {
    throw new Error("release candidate integrated soak receipt did not pass");
  }
  if (receipt.integratedSoak?.trusted !== false) {
    throw new Error("release candidate integrated soak receipt has an unsupported trust claim");
  }
  if (!sameJson(receipt.integratedSoak.workloads, REQUIRED_CONSUMER_SOAK_WORKLOADS)) {
    throw new Error("release candidate integrated soak workload coverage is incomplete");
  }
  if (!sameJson(receipt.integratedSoak.coverage, REQUIRED_CONSUMER_SOAK_COVERAGE)) {
    throw new Error("release candidate integrated soak path coverage is incomplete");
  }
  const { receiptHash, ...unsigned } = receipt;
  if (typeof receiptHash !== "string" || receiptHash !== digestText(canonicalJson(unsigned))) {
    throw new Error("release candidate consumer receipt hash is stale or invalid");
  }
  return Object.freeze({
    artifactDigest: expectedArtifactDigest,
    packageCount: artifact.packageNames.length,
    receiptHash,
    status: "passed",
  });
}
