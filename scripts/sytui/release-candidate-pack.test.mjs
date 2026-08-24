import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  buildArtifactManifest,
  canonicalJson,
  digestText,
  validateReleaseCandidate,
} from "./release-candidate-pack-support.mjs";

const PACKAGE_NAME = "sytui";
const PACKAGE_VERSION = "0.0.0";
const NODE_ENGINE = ">=22 <25";
const PACKAGE_MANIFEST = Object.freeze({
  name: PACKAGE_NAME,
  version: PACKAGE_VERSION,
  private: true,
  license: "MIT",
  type: "module",
  main: "./dist/index.js",
  types: "./dist/index.d.ts",
  exports: {
    ".": { types: "./dist/index.d.ts", import: "./dist/index.js" },
  },
  dependencies: { "@sytui/core": PACKAGE_VERSION },
  engines: { node: NODE_ENGINE },
});
const METADATA = Object.freeze({
  currentChannel: "incubation-alpha",
  packageSet: {
    version: PACKAGE_VERSION,
    private: true,
    nodeEngine: NODE_ENGINE,
    internalDependencyPins: "exact",
    packageNames: [PACKAGE_NAME],
  },
});
const SPEC_MANIFEST = Object.freeze({
  contractId: "sytui.core",
  revision: "0.7",
  semanticHash: "a".repeat(64),
  manifestDigest: "b".repeat(64),
});

function candidate() {
  const metadata = { ...PACKAGE_MANIFEST };
  const tarball = { filename: "sytui-0.0.0.tgz", sha256: "c".repeat(64) };
  return buildArtifactManifest({
    metadata: METADATA,
    packageNames: [PACKAGE_NAME],
    packages: [
      {
        name: PACKAGE_NAME,
        metadata,
        metadataDigest: digestText(canonicalJson(metadata)),
        tarball,
      },
    ],
    specManifest: SPEC_MANIFEST,
  });
}

test("validates a lockstep private package set and exact spec identity", () => {
  const artifact = candidate();
  const entries = new Map([[PACKAGE_NAME, { manifest: PACKAGE_MANIFEST }]]);
  assert.doesNotThrow(() => validateReleaseCandidate(artifact, METADATA, SPEC_MANIFEST, entries));
  assert.deepEqual(artifact.packageSet.packageNames, [PACKAGE_NAME]);
  assert.equal(artifact.spec.manifestDigest, SPEC_MANIFEST.manifestDigest);
});

test("refuses a spec hash mutation before consumer installation", () => {
  const artifact = candidate();
  const entries = new Map([[PACKAGE_NAME, { manifest: PACKAGE_MANIFEST }]]);
  const mismatched = structuredClone(artifact);
  mismatched.spec.semanticHash = "d".repeat(64);
  assert.throws(
    () => validateReleaseCandidate(mismatched, METADATA, SPEC_MANIFEST, entries),
    /spec identity or hash changed/u,
  );
  assert.equal(artifact.spec.semanticHash, SPEC_MANIFEST.semanticHash);
});

test("refuses a changed internal pin and does not permit a package rollback", () => {
  const artifact = candidate();
  const entries = new Map([[PACKAGE_NAME, { manifest: PACKAGE_MANIFEST }]]);
  const mismatched = structuredClone(artifact);
  mismatched.packages[0].metadata.dependencies["@sytui/core"] = "0.0.1";
  assert.throws(
    () => validateReleaseCandidate(mismatched, METADATA, SPEC_MANIFEST, entries),
    /metadata changed/u,
  );
  assert.equal(artifact.packages[0].metadata.dependencies["@sytui/core"], PACKAGE_VERSION);
});

test("keeps release candidate command offline and hook-free", () => {
  const source = readFileSync(new URL("./release-candidate-pack.mjs", import.meta.url), "utf8");
  assert.match(source, /--ignore-scripts/u);
  assert.match(source, /--registry=/u);
  assert.doesNotMatch(source, /--legacy-peer-deps|--omit=peer/u);
});
