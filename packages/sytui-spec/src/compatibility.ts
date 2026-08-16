import {
  contractFailure,
  contractSuccess,
  safeContractValue,
  type ContractResult,
} from "./errors.ts";
import {
  SYTUI_CORE_CONTRACT_ID,
  isCanonicalGeneration,
  type ContractManifest,
  type FeatureRevision,
} from "./manifest.ts";
import { isExactV0Revision, revisionsMatch, type RevisionReference } from "./revision.ts";

const MAX_AXIS_ITEMS = 64;
const SEMVER_PATTERN =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

export interface PackageAxis {
  readonly packageId: string;
  readonly version: string;
}

export interface CapabilityEvidence {
  readonly capabilityId: string;
  readonly routeGeneration: string;
  readonly state: "observed" | "unknown" | "unsupported";
}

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
  manifest: ContractManifest,
  support: CompatibilitySupport,
  request: CompatibilityRequest,
): ContractResult<NegotiatedCompatibility> {
  const limitFailure = checkAxisLimits(support, request);
  if (limitFailure !== null) return limitFailure;

  const expectedSpec = {
    contractId: manifest.contractId,
    revision: manifest.revision,
  };
  if (!isExactV0Revision(request.spec.revision) || !revisionsMatch(expectedSpec, request.spec)) {
    return contractFailure({
      code: "SYTUI_CONTRACT_REVISION_UNSUPPORTED",
      class: "contract-mismatch",
      operation: "compatibility.negotiate",
      expected: [`${manifest.contractId}:${manifest.revision}`],
      received: [
        `${safeContractValue(request.spec.contractId)}:${safeContractValue(request.spec.revision)}`,
      ],
      remedy: "select an explicitly supported exact v0.x contract revision",
    });
  }
  if (request.spec.semanticHash !== manifest.semanticHash) {
    return contractFailure({
      code: "SYTUI_HASH_MISMATCH",
      class: "contract-mismatch",
      operation: "compatibility.negotiate",
      expected: [manifest.semanticHash],
      received: [safeContractValue(request.spec.semanticHash)],
      remedy: "load the manifest and corpus published for the requested contract revision",
    });
  }
  if (
    !isCanonicalGeneration(support.generation) ||
    !isCanonicalGeneration(request.generation) ||
    support.generation !== request.generation
  ) {
    return contractFailure({
      code: "SYTUI_STALE_GENERATION",
      class: "stale-generation",
      operation: "compatibility.negotiate",
      expected: [support.generation],
      received: [safeContractValue(request.generation)],
      remedy: "discard stale work and negotiate again with the current generation",
      retryability: "after-correction",
    });
  }
  if (!packagesMatch(support.package, request.package)) {
    return contractFailure({
      code: "SYTUI_PACKAGE_VERSION_UNSUPPORTED",
      class: "contract-mismatch",
      operation: "compatibility.negotiate",
      expected: [`${support.package.packageId}:${support.package.version}`],
      received: [
        `${safeContractValue(request.package.packageId)}:${safeContractValue(request.package.version)}`,
      ],
      remedy:
        "use the exact supported package build and negotiate its contract revision separately",
    });
  }

  for (const adapter of request.adapters) {
    if (!isExactV0Revision(adapter.revision) || !hasRevision(support.adapters, adapter)) {
      return contractFailure({
        code: "SYTUI_ADAPTER_REVISION_UNSUPPORTED",
        class: "contract-mismatch",
        operation: "compatibility.negotiate",
        expected: support.adapters.map(formatRevision),
        received: [formatRevision(adapter)],
        remedy: "select an exact supported adapter revision or remove the adapter request",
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
        received: [safeContractValue(profile)],
        remedy: "select a profile with published vectors for this host",
        terminalOutcome: "unavailable",
      });
    }
  }

  const selectedRequired: FeatureRevision[] = [];
  for (const feature of manifest.requiredFeatures) {
    const failure = requireFeature(manifest, support, feature);
    if (failure !== null) return failure;
    appendFeature(selectedRequired, feature);
  }
  for (const feature of request.requiredFeatures) {
    const failure = requireFeature(manifest, support, feature);
    if (failure !== null) return failure;
    appendFeature(selectedRequired, feature);
  }

  const selectedOptional: FeatureRevision[] = [];
  const unavailableOptional: FeatureRevision[] = [];
  for (const feature of request.optionalFeatures) {
    const known = findKnownFeature(manifest, feature.featureId);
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

  const capabilities = request.capabilities.map((capabilityId) => {
    const evidence = support.capabilities.find(
      (candidate) => candidate.capabilityId === capabilityId,
    );
    return Object.freeze(
      evidence === undefined
        ? {
            capabilityId,
            routeGeneration: support.generation,
            state: "unknown" as const,
          }
        : { ...evidence },
    );
  });

  return contractSuccess(
    Object.freeze({
      generation: request.generation,
      package: Object.freeze({ ...request.package }),
      spec: Object.freeze({
        contractId: SYTUI_CORE_CONTRACT_ID,
        revision: manifest.revision,
        semanticHash: manifest.semanticHash,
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

function checkAxisLimits(
  support: CompatibilitySupport,
  request: CompatibilityRequest,
): ContractResult<never> | null {
  const counts = [
    support.adapters.length,
    support.features.length,
    support.profiles.length,
    support.capabilities.length,
    request.adapters.length,
    request.requiredFeatures.length,
    request.optionalFeatures.length,
    request.profiles.length,
    request.capabilities.length,
  ];
  const received = counts.find((count) => count > MAX_AXIS_ITEMS);
  if (received === undefined) return null;
  return contractFailure({
    code: "SYTUI_AXIS_LIMIT_EXCEEDED",
    class: "resource-limit",
    operation: "compatibility.negotiate",
    expected: [`at most ${MAX_AXIS_ITEMS} values per axis`],
    received: [`${received} values`],
    remedy: "reduce the negotiation offer to the bounded supported axis set",
    retryability: "after-correction",
  });
}

function requireFeature(
  manifest: ContractManifest,
  support: CompatibilitySupport,
  feature: FeatureRevision,
): ContractResult<never> | null {
  const known = findKnownFeature(manifest, feature.featureId);
  if (known === undefined) {
    return contractFailure({
      code: "SYTUI_UNKNOWN_CRITICAL_FEATURE",
      class: "contract-mismatch",
      operation: "compatibility.negotiate",
      expected: allKnownFeatures(manifest).map(formatFeature),
      received: [formatFeature(feature)],
      remedy: "remove the unknown critical feature or use a manifest that defines it",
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
    });
  }
  return null;
}

function packagesMatch(expected: PackageAxis, received: PackageAxis): boolean {
  return (
    expected.packageId === received.packageId &&
    expected.version === received.version &&
    SEMVER_PATTERN.test(expected.version) &&
    SEMVER_PATTERN.test(received.version)
  );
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

function formatRevision(revision: RevisionReference): string {
  return `${safeContractValue(revision.contractId)}:${safeContractValue(revision.revision)}`;
}

function formatFeature(feature: FeatureRevision): string {
  return `${safeContractValue(feature.featureId)}:${safeContractValue(feature.revision)}`;
}
