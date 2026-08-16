import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  computeManifestDigest,
  computeRevisionDigest,
  CONTRACT_IDS,
  negotiateCompatibility,
  parseRevision,
  sha256Text,
  verifyManifest,
  type CompatibilityRequest,
  type CompatibilitySupport,
  type ContractId,
  type ContractManifest,
  type ContractResult,
} from "../src/index.ts";

const manifestUrl = new URL("../../../spec/sytui/manifest.json", import.meta.url);
const vectorsUrl = new URL("../../../spec/sytui/revision-vectors.json", import.meta.url);

interface UnknownObject {
  readonly [key: string]: unknown;
}

interface DigestInput {
  readonly contractId: ContractId;
  readonly revision: string;
  readonly semanticDescriptor: string;
  readonly schemaDescriptor: string;
}

function readJson(url: URL): unknown {
  return JSON.parse(readFileSync(url, "utf8"));
}

function requireSuccess<Value>(result: ContractResult<Value>): Value {
  if (!result.ok) throw new Error(`expected success, received ${result.error.code}`);
  return result.value;
}

function requireFailureCode<Value>(result: ContractResult<Value>): string {
  if (result.ok) throw new Error("expected a typed contract failure");
  expect(result.error.expected.length).toBeGreaterThan(0);
  expect(result.error.received.length).toBeGreaterThan(0);
  expect(result.error.remedy.length).toBeGreaterThan(0);
  return result.error.code;
}

function loadManifest(): ContractManifest {
  return requireSuccess(verifyManifest(readJson(manifestUrl)));
}

function support(): CompatibilitySupport {
  return {
    generation: "7",
    package: { packageId: "@sytui/spec", version: "0.0.0" },
    adapters: [{ contractId: "native-tsx", revision: "0.1" }],
    features: [
      { featureId: "complete-scene-replacement", revision: "0.1" },
      { featureId: "accessibility-bridge", revision: "0.1" },
    ],
    profiles: ["sytui-unicode-17-narrow-v1", "default:0.1"],
    capabilities: [{ capabilityId: "mouse", routeGeneration: "4", state: "observed" }],
  };
}

function request(manifest: ContractManifest): CompatibilityRequest {
  return {
    generation: "7",
    package: { packageId: "@sytui/spec", version: "0.0.0" },
    spec: {
      contractId: manifest.contractId,
      revision: manifest.revision,
      semanticHash: manifest.semanticHash,
    },
    adapters: [{ contractId: "native-tsx", revision: "0.1" }],
    requiredFeatures: [],
    optionalFeatures: [{ featureId: "accessibility-bridge", revision: "0.1" }],
    profiles: ["sytui-unicode-17-narrow-v1"],
    capabilities: ["mouse", "kitty-keyboard"],
  };
}

function isUnknownObject(value: unknown): value is UnknownObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isContractId(value: unknown): value is ContractId {
  return typeof value === "string" && CONTRACT_IDS.some((contractId) => contractId === value);
}

function loadDigestInputs(): readonly DigestInput[] {
  const vectors = readJson(vectorsUrl);
  if (!isUnknownObject(vectors) || !Array.isArray(vectors.digestInputs)) {
    throw new Error("revision vectors are missing digest inputs");
  }
  return vectors.digestInputs.map((value) => {
    if (
      !isUnknownObject(value) ||
      !isContractId(value.contractId) ||
      typeof value.revision !== "string" ||
      typeof value.semanticDescriptor !== "string" ||
      typeof value.schemaDescriptor !== "string"
    ) {
      throw new Error("revision vector digest input is malformed");
    }
    return {
      contractId: value.contractId,
      revision: value.revision,
      semanticDescriptor: value.semanticDescriptor,
      schemaDescriptor: value.schemaDescriptor,
    };
  });
}

describe("SyTUI contract manifest", () => {
  it("reproduces manifest, semantic, schema, and vector-set digests", () => {
    const manifest = loadManifest();
    const vectorBytes = readFileSync(vectorsUrl, "utf8");

    expect(computeManifestDigest(manifest)).toBe(manifest.manifestDigest);
    expect(sha256Text(vectorBytes)).toBe(manifest.vectorSetDigest);
    expect(manifest.revisions).toHaveLength(CONTRACT_IDS.length);
    expect(Object.isFrozen(manifest)).toBe(true);
    expect(Object.isFrozen(manifest.revisions)).toBe(true);

    for (const input of loadDigestInputs()) {
      const record = manifest.revisions.find(
        (candidate) => candidate.contractId === input.contractId,
      );
      expect(record, input.contractId).toBeDefined();
      if (record === undefined) throw new Error(`missing ${input.contractId} revision`);
      expect(
        computeRevisionDigest(
          "semantic",
          input.contractId,
          input.revision,
          input.semanticDescriptor,
        ),
      ).toBe(record.semanticHash);
      expect(
        computeRevisionDigest("schema", input.contractId, input.revision, input.schemaDescriptor),
      ).toBe(record.schemaHash);
    }
  });

  it("rejects malformed and hash-mismatched manifests with remedies", () => {
    const manifest = loadManifest();
    const { revision: omittedRevision, ...malformed } = manifest;
    expect(omittedRevision).toBe("0.1");

    expect(requireFailureCode(verifyManifest(malformed))).toBe("SYTUI_MANIFEST_MALFORMED");
    expect(
      requireFailureCode(
        verifyManifest({
          ...manifest,
          manifestDigest: "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff",
        }),
      ),
    ).toBe("SYTUI_HASH_MISMATCH");
  });

  it("accepts only immutable major.minor revision syntax", () => {
    expect(parseRevision("0.1").ok).toBe(true);
    for (const value of ["latest", "^0.1", "0.1.0", "01.1", "0.01"]) {
      expect(requireFailureCode(parseRevision(value))).toBe("SYTUI_REVISION_MALFORMED");
    }
  });
});

describe("SyTUI compatibility negotiation", () => {
  it("accepts the exact current revision and keeps all axes separate", () => {
    const manifest = loadManifest();
    const result = requireSuccess(negotiateCompatibility(manifest, support(), request(manifest)));

    expect(result.spec.revision).toBe("0.1");
    expect(result.package.version).toBe("0.0.0");
    expect(result.adapters).toEqual([{ contractId: "native-tsx", revision: "0.1" }]);
    expect(result.features.required).toEqual([
      { featureId: "complete-scene-replacement", revision: "0.1" },
    ]);
    expect(result.features.optional).toEqual([
      { featureId: "accessibility-bridge", revision: "0.1" },
    ]);
    expect(result.profiles).toEqual(["sytui-unicode-17-narrow-v1"]);
    expect(result.capabilities).toEqual([
      { capabilityId: "mouse", routeGeneration: "4", state: "observed" },
      { capabilityId: "kitty-keyboard", routeGeneration: "7", state: "unknown" },
    ]);
  });

  it.each(["0.0", "0.2"])("rejects unsupported exact revision %s", (revision) => {
    const manifest = loadManifest();
    const candidate = request(manifest);
    const result = negotiateCompatibility(manifest, support(), {
      ...candidate,
      spec: { ...candidate.spec, revision },
    });

    expect(requireFailureCode(result)).toBe("SYTUI_CONTRACT_REVISION_UNSUPPORTED");
  });

  it("rejects a semantic hash mismatch", () => {
    const manifest = loadManifest();
    const candidate = request(manifest);
    const result = negotiateCompatibility(manifest, support(), {
      ...candidate,
      spec: {
        ...candidate.spec,
        semanticHash: "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff",
      },
    });

    expect(requireFailureCode(result)).toBe("SYTUI_HASH_MISMATCH");
  });

  it("rejects unknown critical features and degrades unknown optional features", () => {
    const manifest = loadManifest();
    const candidate = request(manifest);
    const critical = negotiateCompatibility(manifest, support(), {
      ...candidate,
      requiredFeatures: [{ featureId: "future-critical", revision: "0.1" }],
    });
    expect(requireFailureCode(critical)).toBe("SYTUI_UNKNOWN_CRITICAL_FEATURE");

    const optional = requireSuccess(
      negotiateCompatibility(manifest, support(), {
        ...candidate,
        optionalFeatures: [{ featureId: "future-optional", revision: "0.1" }],
      }),
    );
    expect(optional.features.optional).toEqual([]);
    expect(optional.features.unavailableOptional).toEqual([
      { featureId: "future-optional", revision: "0.1" },
    ]);
  });

  it("rejects stale generations before state admission", () => {
    const manifest = loadManifest();
    const result = negotiateCompatibility(manifest, support(), {
      ...request(manifest),
      generation: "6",
    });

    expect(requireFailureCode(result)).toBe("SYTUI_STALE_GENERATION");
  });

  it("never substitutes a matching package version for the contract revision", () => {
    const manifest = loadManifest();
    const candidate = request(manifest);
    const result = negotiateCompatibility(manifest, support(), {
      ...candidate,
      package: { packageId: "@sytui/spec", version: "0.1.0" },
      spec: { ...candidate.spec, revision: "0.2" },
    });

    expect(requireFailureCode(result)).toBe("SYTUI_CONTRACT_REVISION_UNSUPPORTED");
  });

  it("refuses package, adapter, feature, and profile mismatches on their own axes", () => {
    const manifest = loadManifest();
    const candidate = request(manifest);

    expect(
      requireFailureCode(
        negotiateCompatibility(manifest, support(), {
          ...candidate,
          package: { ...candidate.package, version: "0.1.0" },
        }),
      ),
    ).toBe("SYTUI_PACKAGE_VERSION_UNSUPPORTED");
    expect(
      requireFailureCode(
        negotiateCompatibility(manifest, support(), {
          ...candidate,
          adapters: [{ contractId: "native-tsx", revision: "0.2" }],
        }),
      ),
    ).toBe("SYTUI_ADAPTER_REVISION_UNSUPPORTED");
    expect(
      requireFailureCode(
        negotiateCompatibility(manifest, support(), {
          ...candidate,
          requiredFeatures: [{ featureId: "accessibility-bridge", revision: "0.2" }],
        }),
      ),
    ).toBe("SYTUI_FEATURE_REVISION_UNSUPPORTED");
    expect(
      requireFailureCode(
        negotiateCompatibility(manifest, support(), {
          ...candidate,
          profiles: ["unknown-profile-v1"],
        }),
      ),
    ).toBe("SYTUI_PROFILE_UNSUPPORTED");
  });
});
