import {
  contractErrorContext,
  contractFailure,
  contractSuccess,
  safeContractValue,
  type ContractResult,
  type ContractErrorContext,
} from "./errors.ts";
import {
  SYTUI_CORE_CONTRACT_ID,
  isCanonicalGeneration,
  isSha256Digest,
  SUPPORTED_SYTUI_CORE_REVISIONS,
  verifyManifest,
  type ContractManifest,
  type FeatureRevision,
} from "./manifest.ts";
import { normalizeJsonValue } from "./json.ts";
import {
  isContractIdentifier,
  isExactV0Revision,
  revisionsMatch,
  type RevisionReference,
} from "./revision.ts";

const MAX_AXIS_ITEMS = 64;
const MAX_VERSION_LENGTH = 128;
const SEMVER_PATTERN =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
const SUPPORT_KEYS = Object.freeze([
  "adapters",
  "capabilities",
  "features",
  "generation",
  "package",
  "profiles",
]);
const REQUEST_KEYS = Object.freeze([
  "adapters",
  "capabilities",
  "generation",
  "optionalFeatures",
  "package",
  "profiles",
  "requiredFeatures",
  "spec",
]);
const PACKAGE_KEYS = Object.freeze(["packageId", "version"]);
const REVISION_KEYS = Object.freeze(["contractId", "revision"]);
const SPEC_KEYS = Object.freeze(["contractId", "revision", "semanticHash"]);
const FEATURE_KEYS = Object.freeze(["featureId", "revision"]);
const CAPABILITY_KEYS = Object.freeze(["capabilityId", "routeGeneration", "state"]);
const UNKNOWN_CAPABILITY_KEYS = Object.freeze([
  "capabilityId",
  "reason",
  "routeGeneration",
  "state",
]);

interface UnknownObject {
  readonly [key: string]: unknown;
}

export interface PackageAxis {
  readonly packageId: string;
  readonly version: string;
}

export type CapabilityUnknownReason = "not-reported" | "stale-route-generation";

export type CapabilityEvidence =
  | Readonly<{
      capabilityId: string;
      routeGeneration: string;
      state: "observed" | "unsupported";
    }>
  | Readonly<{
      capabilityId: string;
      routeGeneration: string;
      state: "unknown";
      reason: CapabilityUnknownReason;
    }>;

export interface CompatibilitySupport {
  readonly generation: string;
  readonly package: PackageAxis;
  readonly adapters: readonly RevisionReference[];
  readonly features: readonly FeatureRevision[];
  readonly profiles: readonly string[];
  readonly capabilities: readonly CapabilityEvidence[];
}

export interface CompatibilityRequest {
  readonly generation: string;
  readonly package: PackageAxis;
  readonly spec: Readonly<RevisionReference & { semanticHash: string }>;
  readonly adapters: readonly RevisionReference[];
  readonly requiredFeatures: readonly FeatureRevision[];
  readonly optionalFeatures: readonly FeatureRevision[];
  readonly profiles: readonly string[];
  readonly capabilities: readonly string[];
}

export interface NegotiatedCompatibility {
  readonly generation: string;
  readonly package: PackageAxis;
  readonly spec: Readonly<RevisionReference & { semanticHash: string }>;
  readonly adapters: readonly RevisionReference[];
  readonly features: Readonly<{
    required: readonly FeatureRevision[];
    optional: readonly FeatureRevision[];
    unavailableOptional: readonly FeatureRevision[];
  }>;
  readonly profiles: readonly string[];
  readonly capabilities: readonly CapabilityEvidence[];
}

export function negotiateCompatibility(
  manifestValue: unknown,
  supportValue: unknown,
  requestValue: unknown,
): ContractResult<NegotiatedCompatibility> {
  const verifiedManifest = verifyManifest(manifestValue);
  if (!verifiedManifest.ok) return verifiedManifest;
  const trustedManifest = verifiedManifest.value;
  const manifestContext = contractErrorContext({
    contractId: trustedManifest.contractId,
    contractRevision: trustedManifest.revision,
  });
  const parsedSupport = parseSupport(supportValue, manifestContext);
  if (!parsedSupport.ok) return parsedSupport;
  const parsedRequest = parseRequest(requestValue, manifestContext);
  if (!parsedRequest.ok) return parsedRequest;
  const support = parsedSupport.value;
  const request = parsedRequest.value;
  const context = contractErrorContext({
    contractId: trustedManifest.contractId,
    contractRevision: trustedManifest.revision,
    generation: request.generation,
  });

  const expectedSpec = {
    contractId: trustedManifest.contractId,
    revision: trustedManifest.revision,
  };
  if (
    !isExactV0Revision(request.spec.revision) ||
    !SUPPORTED_SYTUI_CORE_REVISIONS.some((revision) => revision === request.spec.revision) ||
    !revisionsMatch(expectedSpec, request.spec)
  ) {
    return contractFailure({
      code: "SYTUI_CONTRACT_REVISION_UNSUPPORTED",
      class: "contract-mismatch",
      operation: "compatibility.negotiate",
      expected: [`${trustedManifest.contractId}:${trustedManifest.revision}`],
      received: [
        `${safeContractValue(request.spec.contractId)}:${safeContractValue(request.spec.revision)}`,
      ],
      remedy: "select an explicitly supported exact v0.x contract revision",
      context,
    });
  }
  if (request.spec.semanticHash !== trustedManifest.semanticHash) {
    return contractFailure({
      code: "SYTUI_HASH_MISMATCH",
      class: "contract-mismatch",
      operation: "compatibility.negotiate",
      expected: [trustedManifest.semanticHash],
      received: [safeContractValue(request.spec.semanticHash)],
      remedy: "load the manifest and corpus published for the requested contract revision",
      context,
    });
  }
  if (support.generation !== request.generation) {
    return contractFailure({
      code: "SYTUI_STALE_GENERATION",
      class: "stale-generation",
      operation: "compatibility.negotiate",
      expected: [support.generation],
      received: [request.generation],
      remedy: "discard stale work and negotiate again with the current generation",
      retryability: "after-correction",
      context,
    });
  }
  if (!packagesMatch(support.package, request.package)) {
    return contractFailure({
      code: "SYTUI_PACKAGE_VERSION_UNSUPPORTED",
      class: "contract-mismatch",
      operation: "compatibility.negotiate",
      expected: [`${support.package.packageId}:${support.package.version}`],
      received: [`${request.package.packageId}:${request.package.version}`],
      remedy:
        "use the exact supported package build and negotiate its contract revision separately",
      context,
    });
  }

  for (const adapter of request.adapters) {
    if (!hasRevision(support.adapters, adapter)) {
      return contractFailure({
        code: "SYTUI_ADAPTER_REVISION_UNSUPPORTED",
        class: "contract-mismatch",
        operation: "compatibility.negotiate",
        expected: support.adapters.map(formatRevision),
        received: [formatRevision(adapter)],
        remedy: "select an exact supported adapter revision or remove the adapter request",
        context,
      });
    }
  }
  for (const profile of request.profiles) {
    if (!support.profiles.includes(profile)) {
      return contractFailure({
        code: "SYTUI_PROFILE_UNSUPPORTED",
        class: "unavailable-capability",
        operation: "compatibility.negotiate",
        expected: support.profiles,
        received: [profile],
        remedy: "select a profile with published vectors for this host",
        terminalOutcome: "unavailable",
        context,
      });
    }
  }

  const selectedRequired: FeatureRevision[] = [];
  for (const feature of trustedManifest.requiredFeatures) {
    const failure = requireFeature(trustedManifest, support, feature);
    if (failure !== null) return failure;
    appendFeature(selectedRequired, feature);
  }
  for (const feature of request.requiredFeatures) {
    const failure = requireFeature(trustedManifest, support, feature);
    if (failure !== null) return failure;
    appendFeature(selectedRequired, feature);
  }

  const selectedOptional: FeatureRevision[] = [];
  const unavailableOptional: FeatureRevision[] = [];
  for (const feature of request.optionalFeatures) {
    const known = findKnownFeature(trustedManifest, feature.featureId);
    if (
      known !== undefined &&
      known.revision === feature.revision &&
      hasFeature(support.features, feature)
    ) {
      appendFeature(selectedOptional, feature);
    } else {
      appendFeature(unavailableOptional, feature);
    }
  }

  const capabilities = request.capabilities.map((capabilityId) =>
    selectCapabilityEvidence(support, capabilityId),
  );

  return contractSuccess(
    Object.freeze({
      generation: request.generation,
      package: Object.freeze({ ...request.package }),
      spec: Object.freeze({
        contractId: SYTUI_CORE_CONTRACT_ID,
        revision: trustedManifest.revision,
        semanticHash: trustedManifest.semanticHash,
      }),
      adapters: freezeRevisions(request.adapters),
      features: Object.freeze({
        required: freezeFeatures(selectedRequired),
        optional: freezeFeatures(selectedOptional),
        unavailableOptional: freezeFeatures(unavailableOptional),
      }),
      profiles: Object.freeze([...request.profiles]),
      capabilities: Object.freeze(capabilities),
    }),
  );
}

function parseSupport(
  value: unknown,
  context: ContractErrorContext,
): ContractResult<CompatibilitySupport> {
  const normalized = normalizeJsonValue(value);
  if (!normalized.ok) {
    return malformedNegotiation("descriptor-safe compatibility support", value, context);
  }
  const envelope = normalized.value;
  if (!isUnknownObject(envelope) || !hasExactKeys(envelope, SUPPORT_KEYS)) {
    return malformedNegotiation("closed compatibility support envelope", value, context);
  }
  const adaptersValue = envelope.adapters;
  const featuresValue = envelope.features;
  const profilesValue = envelope.profiles;
  const capabilitiesValue = envelope.capabilities;
  if (
    !Array.isArray(adaptersValue) ||
    !Array.isArray(featuresValue) ||
    !Array.isArray(profilesValue) ||
    !Array.isArray(capabilitiesValue)
  ) {
    return malformedNegotiation("array-valued support axes", value, context);
  }
  const limitFailure = checkAxisLimits(
    [adaptersValue, featuresValue, profilesValue, capabilitiesValue],
    context,
  );
  if (limitFailure !== null) return limitFailure;

  const packageAxis = parsePackage(envelope.package);
  const adapters = parseRevisions(adaptersValue);
  const features = parseFeatures(featuresValue);
  const profiles = parseIdentifiers(profilesValue);
  const capabilities = parseCapabilities(capabilitiesValue);
  if (
    !isCanonicalGeneration(envelope.generation) ||
    packageAxis === null ||
    adapters === null ||
    features === null ||
    profiles === null ||
    capabilities === null
  ) {
    return malformedNegotiation("bounded valid support identities and records", value, context);
  }
  return contractSuccess(
    Object.freeze({
      generation: envelope.generation,
      package: packageAxis,
      adapters,
      features,
      profiles,
      capabilities,
    }),
  );
}

function parseRequest(
  value: unknown,
  context: ContractErrorContext,
): ContractResult<CompatibilityRequest> {
  const normalized = normalizeJsonValue(value);
  if (!normalized.ok) {
    return malformedNegotiation("descriptor-safe compatibility request", value, context);
  }
  const envelope = normalized.value;
  if (!isUnknownObject(envelope) || !hasExactKeys(envelope, REQUEST_KEYS)) {
    return malformedNegotiation("closed compatibility request envelope", value, context);
  }
  const adaptersValue = envelope.adapters;
  const requiredFeaturesValue = envelope.requiredFeatures;
  const optionalFeaturesValue = envelope.optionalFeatures;
  const profilesValue = envelope.profiles;
  const capabilitiesValue = envelope.capabilities;
  if (
    !Array.isArray(adaptersValue) ||
    !Array.isArray(requiredFeaturesValue) ||
    !Array.isArray(optionalFeaturesValue) ||
    !Array.isArray(profilesValue) ||
    !Array.isArray(capabilitiesValue)
  ) {
    return malformedNegotiation("array-valued request axes", value, context);
  }
  const limitFailure = checkAxisLimits(
    [adaptersValue, requiredFeaturesValue, optionalFeaturesValue, profilesValue, capabilitiesValue],
    context,
  );
  if (limitFailure !== null) return limitFailure;

  const packageAxis = parsePackage(envelope.package);
  const spec = parseSpec(envelope.spec);
  const adapters = parseRevisions(adaptersValue);
  const requiredFeatures = parseFeatures(requiredFeaturesValue);
  const optionalFeatures = parseFeatures(optionalFeaturesValue);
  const profiles = parseIdentifiers(profilesValue);
  const capabilities = parseIdentifiers(capabilitiesValue);
  if (
    !isCanonicalGeneration(envelope.generation) ||
    packageAxis === null ||
    spec === null ||
    adapters === null ||
    requiredFeatures === null ||
    optionalFeatures === null ||
    profiles === null ||
    capabilities === null ||
    featuresOverlap(requiredFeatures, optionalFeatures)
  ) {
    return malformedNegotiation("bounded valid request identities and records", value, context);
  }
  return contractSuccess(
    Object.freeze({
      generation: envelope.generation,
      package: packageAxis,
      spec,
      adapters,
      requiredFeatures,
      optionalFeatures,
      profiles,
      capabilities,
    }),
  );
}

function parsePackage(value: unknown): PackageAxis | null {
  if (
    !isUnknownObject(value) ||
    !hasExactKeys(value, PACKAGE_KEYS) ||
    !isContractIdentifier(value.packageId) ||
    typeof value.version !== "string" ||
    value.version.length > MAX_VERSION_LENGTH ||
    !SEMVER_PATTERN.test(value.version)
  ) {
    return null;
  }
  return Object.freeze({ packageId: value.packageId, version: value.version });
}

function parseSpec(value: unknown): Readonly<RevisionReference & { semanticHash: string }> | null {
  if (
    !isUnknownObject(value) ||
    !hasExactKeys(value, SPEC_KEYS) ||
    !isContractIdentifier(value.contractId) ||
    typeof value.revision !== "string" ||
    value.revision.length > MAX_VERSION_LENGTH ||
    !isSha256Digest(value.semanticHash)
  ) {
    return null;
  }
  return Object.freeze({
    contractId: value.contractId,
    revision: value.revision,
    semanticHash: value.semanticHash,
  });
}

function parseRevisions(value: readonly unknown[]): readonly RevisionReference[] | null {
  const revisions: RevisionReference[] = [];
  for (const candidate of value) {
    if (
      !isUnknownObject(candidate) ||
      !hasExactKeys(candidate, REVISION_KEYS) ||
      !isContractIdentifier(candidate.contractId) ||
      !isExactV0Revision(candidate.revision) ||
      revisions.some((revision) => revision.contractId === candidate.contractId)
    ) {
      return null;
    }
    revisions.push(
      Object.freeze({ contractId: candidate.contractId, revision: candidate.revision }),
    );
  }
  return Object.freeze(revisions);
}

function parseFeatures(value: readonly unknown[]): readonly FeatureRevision[] | null {
  const features: FeatureRevision[] = [];
  for (const candidate of value) {
    if (
      !isUnknownObject(candidate) ||
      !hasExactKeys(candidate, FEATURE_KEYS) ||
      !isContractIdentifier(candidate.featureId) ||
      !isExactV0Revision(candidate.revision) ||
      features.some((feature) => feature.featureId === candidate.featureId)
    ) {
      return null;
    }
    features.push(Object.freeze({ featureId: candidate.featureId, revision: candidate.revision }));
  }
  return Object.freeze(features);
}

function parseIdentifiers(value: readonly unknown[]): readonly string[] | null {
  const identifiers: string[] = [];
  for (const candidate of value) {
    if (!isContractIdentifier(candidate) || identifiers.includes(candidate)) return null;
    identifiers.push(candidate);
  }
  return Object.freeze(identifiers);
}

function parseCapabilities(value: readonly unknown[]): readonly CapabilityEvidence[] | null {
  const capabilities: CapabilityEvidence[] = [];
  for (const candidate of value) {
    if (
      !isUnknownObject(candidate) ||
      !isContractIdentifier(candidate.capabilityId) ||
      !isCanonicalGeneration(candidate.routeGeneration) ||
      capabilities.some((capability) => capability.capabilityId === candidate.capabilityId)
    ) {
      return null;
    }
    if (candidate.state === "unknown") {
      if (
        !hasExactKeys(candidate, UNKNOWN_CAPABILITY_KEYS) ||
        (candidate.reason !== "not-reported" && candidate.reason !== "stale-route-generation")
      ) {
        return null;
      }
      capabilities.push(
        Object.freeze({
          capabilityId: candidate.capabilityId,
          routeGeneration: candidate.routeGeneration,
          state: candidate.state,
          reason: candidate.reason,
        }),
      );
      continue;
    }
    if (
      !hasExactKeys(candidate, CAPABILITY_KEYS) ||
      (candidate.state !== "observed" && candidate.state !== "unsupported")
    ) {
      return null;
    }
    capabilities.push(
      Object.freeze({
        capabilityId: candidate.capabilityId,
        routeGeneration: candidate.routeGeneration,
        state: candidate.state,
      }),
    );
  }
  return Object.freeze(capabilities);
}

function checkAxisLimits(
  values: readonly (readonly unknown[])[],
  context: ContractErrorContext,
): ContractResult<never> | null {
  const received = values.find((value) => value.length > MAX_AXIS_ITEMS);
  if (received === undefined) return null;
  return contractFailure({
    code: "SYTUI_AXIS_LIMIT_EXCEEDED",
    class: "resource-limit",
    operation: "compatibility.negotiate",
    expected: [`at most ${MAX_AXIS_ITEMS} values per axis`],
    received: [`${received.length} values`],
    remedy: "reduce the negotiation offer to the bounded supported axis set",
    retryability: "after-correction",
    context,
  });
}

function selectCapabilityEvidence(
  support: CompatibilitySupport,
  capabilityId: string,
): CapabilityEvidence {
  const evidence = support.capabilities.find(
    (candidate) => candidate.capabilityId === capabilityId,
  );
  if (evidence === undefined) {
    return Object.freeze({
      capabilityId,
      routeGeneration: support.generation,
      state: "unknown",
      reason: "not-reported",
    });
  }
  if (evidence.routeGeneration !== support.generation) {
    return Object.freeze({
      capabilityId,
      routeGeneration: evidence.routeGeneration,
      state: "unknown",
      reason: "stale-route-generation",
    });
  }
  return Object.freeze({ ...evidence });
}

function requireFeature(
  manifest: ContractManifest,
  support: CompatibilitySupport,
  feature: FeatureRevision,
): ContractResult<never> | null {
  const context = contractErrorContext({
    contractId: manifest.contractId,
    contractRevision: manifest.revision,
    generation: support.generation,
  });
  const known = findKnownFeature(manifest, feature.featureId);
  if (known === undefined) {
    return contractFailure({
      code: "SYTUI_UNKNOWN_CRITICAL_FEATURE",
      class: "contract-mismatch",
      operation: "compatibility.negotiate",
      expected: allKnownFeatures(manifest).map(formatFeature),
      received: [formatFeature(feature)],
      remedy: "remove the unknown critical feature or use a manifest that defines it",
      context,
    });
  }
  if (known.revision !== feature.revision) {
    return contractFailure({
      code: "SYTUI_FEATURE_REVISION_UNSUPPORTED",
      class: "contract-mismatch",
      operation: "compatibility.negotiate",
      expected: [formatFeature(known)],
      received: [formatFeature(feature)],
      remedy: "request the exact supported feature revision",
      context,
    });
  }
  if (!hasFeature(support.features, feature)) {
    return contractFailure({
      code: "SYTUI_REQUIRED_FEATURE_UNAVAILABLE",
      class: "unavailable-capability",
      operation: "compatibility.negotiate",
      expected: [formatFeature(feature)],
      received: support.features.map(formatFeature),
      remedy: "enable the required feature or select a host that supports it",
      terminalOutcome: "unavailable",
      context,
    });
  }
  return null;
}

function packagesMatch(expected: PackageAxis, received: PackageAxis): boolean {
  return expected.packageId === received.packageId && expected.version === received.version;
}

function hasRevision(
  supported: readonly RevisionReference[],
  requested: RevisionReference,
): boolean {
  return supported.some((candidate) => revisionsMatch(candidate, requested));
}

function hasFeature(supported: readonly FeatureRevision[], requested: FeatureRevision): boolean {
  return supported.some(
    (candidate) =>
      candidate.featureId === requested.featureId && candidate.revision === requested.revision,
  );
}

function findKnownFeature(
  manifest: ContractManifest,
  featureId: string,
): FeatureRevision | undefined {
  return allKnownFeatures(manifest).find((feature) => feature.featureId === featureId);
}

function allKnownFeatures(manifest: ContractManifest): readonly FeatureRevision[] {
  return [...manifest.requiredFeatures, ...manifest.optionalFeatures];
}

function appendFeature(target: FeatureRevision[], feature: FeatureRevision): void {
  if (!target.some((candidate) => candidate.featureId === feature.featureId)) {
    target.push(Object.freeze({ ...feature }));
  }
}

function freezeFeatures(features: readonly FeatureRevision[]): readonly FeatureRevision[] {
  return Object.freeze(features.map((feature) => Object.freeze({ ...feature })));
}

function freezeRevisions(revisions: readonly RevisionReference[]): readonly RevisionReference[] {
  return Object.freeze(revisions.map((revision) => Object.freeze({ ...revision })));
}

function featuresOverlap(
  required: readonly FeatureRevision[],
  optional: readonly FeatureRevision[],
): boolean {
  return required.some((left) => optional.some((right) => left.featureId === right.featureId));
}

function formatRevision(revision: RevisionReference): string {
  return `${safeContractValue(revision.contractId)}:${safeContractValue(revision.revision)}`;
}

function formatFeature(feature: FeatureRevision): string {
  return `${safeContractValue(feature.featureId)}:${safeContractValue(feature.revision)}`;
}

function malformedNegotiation(
  expected: string,
  received: unknown,
  context: ContractErrorContext,
): ContractResult<never> {
  return contractFailure({
    code: "SYTUI_NEGOTIATION_MALFORMED",
    class: "invalid-input",
    operation: "compatibility.negotiate",
    expected: [expected],
    received: [safeContractValue(received)],
    remedy: "provide a closed bounded compatibility support and request envelope",
    context,
  });
}

function isUnknownObject(value: unknown): value is UnknownObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasExactKeys(value: UnknownObject, expected: readonly string[]): boolean {
  return (
    Object.keys(value).length === expected.length &&
    expected.every((key) => Object.hasOwn(value, key))
  );
}
