import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PACKAGES_ROOT = resolve(PACKAGE_ROOT, "..");
const REPOSITORY_ROOT = resolve(PACKAGE_ROOT, "../..");
const CI_WORKFLOW = join(REPOSITORY_ROOT, ".github/workflows/ci.yml");
const SPEC_MANIFEST = join(REPOSITORY_ROOT, "spec/sytui/manifest.json");
const NPM_COMMAND = process.platform === "win32" ? "npm.cmd" : "npm";
const TAR_COMMAND = process.platform === "win32" ? "tar.exe" : "tar";
const NODE_ENGINE = ">=22 <25";
const EXPECTED_PACKAGE_NAMES = Object.freeze([
  "sytui",
  "@sytui/controllers",
  "@sytui/core",
  "@sytui/extension-host",
  "@sytui/extension-sdk",
  "@sytui/host-node",
  "@sytui/jsx",
  "@sytui/primitives",
  "@sytui/react",
  "@sytui/solid",
  "@sytui/spec",
  "@sytui/testing",
  "@sytui/ui",
  "@sytui/vue",
]);

function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

function packageManifests() {
  return readdirSync(PACKAGES_ROOT, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && /^sytui(?:-|$)/u.test(entry.name))
    .toSorted((left, right) => left.name.localeCompare(right.name))
    .map((entry) => readJson(join(PACKAGES_ROOT, entry.name, "package.json")));
}

function internalDependencyEntries(manifest) {
  return ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"]
    .flatMap((field) => Object.entries(manifest[field] ?? {}))
    .filter(([dependency]) => EXPECTED_PACKAGE_NAMES.includes(dependency));
}

test("keeps the private package set on one release metadata contract", () => {
  const metadata = readJson(join(PACKAGE_ROOT, "release-metadata.json"));
  const manifests = packageManifests();

  assert.equal(metadata.schemaVersion, 1);
  assert.equal(metadata.currentChannel, "incubation-alpha");
  assert.deepEqual(metadata.packageSet.packageNames, EXPECTED_PACKAGE_NAMES);
  assert.equal(metadata.packageSet.version, "0.0.0");
  assert.equal(metadata.packageSet.private, true);
  assert.equal(metadata.packageSet.nodeEngine, NODE_ENGINE);
  assert.equal(metadata.packageSet.internalDependencyPins, "exact");
  assert.deepEqual(
    manifests.map((manifest) => manifest.name),
    EXPECTED_PACKAGE_NAMES,
  );

  for (const manifest of manifests) {
    assert.equal(manifest.version, metadata.packageSet.version, manifest.name);
    assert.equal(manifest.private, metadata.packageSet.private, manifest.name);
    assert.deepEqual(manifest.engines, { node: NODE_ENGINE }, manifest.name);
    for (const [dependency, version] of internalDependencyEntries(manifest)) {
      assert.equal(version, metadata.packageSet.version, `${manifest.name} ${dependency}`);
    }
  }
});

test("keeps the facade export map on its canonical public roots", () => {
  const facade = packageManifests().find((manifest) => manifest.name === "sytui");

  assert.ok(facade);
  assert.deepEqual(Object.keys(facade.exports), [
    ".",
    "./starter",
    "./jsx-runtime",
    "./jsx-dev-runtime",
    "./ui",
    "./package.json",
  ]);
  assert.deepEqual(facade.exports["."], {
    types: "./dist/index.d.ts",
    import: "./dist/index.js",
  });
  assert.deepEqual(facade.exports["./ui"], {
    types: "./dist/ui.d.ts",
    import: "./dist/ui.js",
  });
});

test("documents the current incubation-alpha contract", () => {
  const metadata = readJson(join(PACKAGE_ROOT, "release-metadata.json"));
  const specManifest = readJson(SPEC_MANIFEST);

  assert.deepEqual(metadata.runtimeEvidence, {
    node: {
      versions: ["22.x", "24.x"],
      required: true,
      workflow: ".github/workflows/ci.yml",
      job: "sytui",
    },
  });
  assert.deepEqual(metadata.contract, {
    id: specManifest.contractId,
    revision: specManifest.revision,
    migrationKey: "contract-major-minor",
  });
  assert.deepEqual(Object.keys(metadata.channels), ["incubation-alpha"]);
  assert.deepEqual(metadata.channels["incubation-alpha"], {
    version: "0.0.0",
    publication: "private-only",
    releaseAuthorization: "not-authorized",
    breakingChanges: "allowed-with-notice",
    deprecation: "document-before-removal",
    migration: "contract-major-minor",
  });
});

test("requires Node 22 and Node 24 evidence cells in SyTUI CI", () => {
  const workflow = readFileSync(CI_WORKFLOW, "utf8");
  const sytuiJob = workflow.match(/\n  sytui:\n([\s\S]*?)\n  model_catalog:\n/u)?.[1];

  assert.equal(typeof sytuiJob, "string");
  assert.match(sytuiJob, /node-version: \["22\.x", "24\.x"\]/u);
  assert.match(sytuiJob, /node-version: \$\{\{ matrix\.node-version \}\}/u);
  assert.doesNotMatch(sytuiJob, /acceptance:natives|\brust\b|\bgo\b|\bwasm\b/u);
});

test("preserves release metadata in the packed manifest without publishing it", () => {
  const workspace = mkdtempSync(join(tmpdir(), "sytui-metadata-pack-"));
  const cache = mkdtempSync(join(tmpdir(), "sytui-metadata-cache-"));
  try {
    const records = JSON.parse(
      execFileSync(
        NPM_COMMAND,
        [
          "pack",
          "--ignore-scripts",
          "--pack-destination",
          workspace,
          "--cache",
          cache,
          "--json",
          "--loglevel=error",
        ],
        {
          cwd: PACKAGE_ROOT,
          encoding: "utf8",
        },
      ),
    );
    const filename = records[0]?.filename;
    assert.equal(typeof filename, "string");
    const tarball = join(workspace, filename);
    const packedManifest = readJsonFromTar(tarball, "package/package.json");
    const sourceManifest = readJson(join(PACKAGE_ROOT, "package.json"));
    const packedFiles = listTar(tarball);

    assert.equal(packedManifest.private, true);
    assert.equal(packedManifest.version, "0.0.0");
    assert.deepEqual(packedManifest.engines, sourceManifest.engines);
    assert.equal(sourceManifest.files.includes("STABILITY.md"), true);
    assert.equal(packedFiles.includes("package/STABILITY.md"), true);
    for (const documentation of ["docs/api.md", "docs/migration-guide.md", "docs/quickstart.md"]) {
      assert.equal(
        packedFiles.includes(`package/${documentation}`),
        true,
        `packed package must include ${documentation}`,
      );
    }
    assert.equal(
      packedFiles.includes("package/docs/product-roadmap.md"),
      false,
      "internal product roadmap must not ship in the package",
    );
    assert.equal(
      packedFiles.includes("package/release-metadata.json"),
      false,
      "repository-only release metadata must not be advertised as a package asset",
    );
  } finally {
    rmSync(workspace, { force: true, recursive: true });
    rmSync(cache, { force: true, recursive: true });
  }
});

function readJsonFromTar(tarball, path) {
  return JSON.parse(execFileSync(TAR_COMMAND, ["-xOf", tarball, path], { encoding: "utf8" }));
}

function listTar(tarball) {
  return execFileSync(TAR_COMMAND, ["-tf", tarball], { encoding: "utf8" })
    .split(/\r?\n/u)
    .filter(Boolean);
}
