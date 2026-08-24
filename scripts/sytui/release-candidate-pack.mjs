#!/usr/bin/env node

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  PUBLIC_PACKAGE_NAMES,
  assertPackageInventory,
  assertPackedEntryMetadata,
  assertPackedExportTargets,
  assertRuntimeDependencyGraph,
  packageBuildOrder,
  packageEntries,
  readPackedArchiveEntries,
  readPackedMetadata,
} from "./pack-smoke-support.mjs";
import {
  addPackedExternalPackage,
  assertInstalledRuntimeGraph,
  launchLocalRegistry,
  startLocalRegistry,
} from "./pack-registry.mjs";
import {
  buildArtifactManifest,
  canonicalJson,
  commandEnvironment,
  computeSpecManifestDigest,
  createTemporaryDirectory,
  digestText,
  npmCommand,
  packDirectory,
  readJson,
  removeTemporaryDirectory,
  repositoryRoot,
  runCommand,
  sameJson,
  buildReleaseCandidateReceipt,
  validateReleaseCandidate,
  validateReleaseCandidateReceipt,
  writeArtifact,
  writeReleaseCandidateReceipt,
  writeConsumer,
} from "./release-candidate-pack-support.mjs";

const ROOT = repositoryRoot();
const METADATA_PATH = join(ROOT, "packages/sytui/release-metadata.json");
const SPEC_PATH = join(ROOT, "spec/sytui/manifest.json");

function parseArguments(args) {
  const outputIndex = args.indexOf("--output");
  if (outputIndex === -1) return null;
  const output = args[outputIndex + 1];
  if (typeof output !== "string" || output.startsWith("--")) {
    throw new Error("--output requires a directory");
  }
  return resolve(output);
}

function readReleaseInputs() {
  const metadata = readJson(METADATA_PATH);
  const specManifest = readJson(SPEC_PATH);
  if (metadata.packageSet?.version !== "0.0.0" || metadata.packageSet?.private !== true) {
    throw new Error("release metadata must remain private 0.0.0");
  }
  if (metadata.packageSet?.nodeEngine !== ">=22 <25") {
    throw new Error("release metadata has an unsupported Node engine");
  }
  if (typeof specManifest.manifestDigest !== "string") {
    throw new Error("spec manifest has no trusted manifest digest");
  }
  if (computeSpecManifestDigest(specManifest) !== specManifest.manifestDigest) {
    throw new Error("spec manifest digest does not match its immutable fields");
  }
  if (
    metadata.contract?.id !== specManifest.contractId ||
    metadata.contract?.revision !== specManifest.revision
  ) {
    throw new Error("release metadata contract does not match the spec manifest");
  }
  if (
    metadata.packageSet.packageNames.length !== PUBLIC_PACKAGE_NAMES.length ||
    !metadata.packageSet.packageNames.every((name) => PUBLIC_PACKAGE_NAMES.includes(name))
  ) {
    throw new Error("release metadata package set is not the closed public SyTUI set");
  }
  return { metadata, specManifest };
}

function packageRecords(packageNames, entries, tarballs, packedManifests) {
  return packageNames.map((name) => {
    const entry = entries.get(name);
    const tarball = tarballs.get(name);
    const metadata = packedManifests.get(name);
    if (entry === undefined || tarball === undefined || metadata === undefined) {
      throw new Error(`release candidate is missing ${name}`);
    }
    return {
      name,
      metadata,
      metadataDigest: digestText(canonicalJson(metadata)),
      tarball: { filename: tarball.filename, sha256: tarball.digest },
    };
  });
}

function assertTarballMetadata(artifact, tarballs, environment) {
  for (const record of artifact.packages) {
    const tarball = tarballs.get(record.name);
    if (tarball === undefined)
      throw new Error(`release candidate has no tarball for ${record.name}`);
    if (record.tarball.sha256 !== tarball.digest)
      throw new Error(`release candidate tarball digest changed for ${record.name}`);
    const packed = readPackedMetadata(tarball.path, record.name, environment, runCommand);
    if (!sameJson(packed, record.metadata))
      throw new Error(`release candidate packed metadata changed for ${record.name}`);
    assertPackedExportTargets(
      record.name,
      packed,
      readPackedArchiveEntries(tarball.path, record.name, environment, runCommand),
    );
  }
}

function assertMismatchedArtifactRefused(artifact, metadata, specManifest, entries) {
  const original = canonicalJson(artifact);
  const mismatched = structuredClone(artifact);
  mismatched.spec.manifestDigest = "f".repeat(64);
  let refused = false;
  try {
    validateReleaseCandidate(mismatched, metadata, specManifest, entries);
  } catch (error) {
    refused = true;
    if (!(error instanceof Error) || !error.message.includes("spec identity or hash")) throw error;
  }
  if (!refused) throw new Error("mismatched release candidate was admitted");
  if (canonicalJson(artifact) !== original)
    throw new Error("release candidate rollback mutated the original");
  return Object.freeze({ refused: true, rollbackPreserved: true });
}

function installConsumer(consumer, environment, registryUrl) {
  runCommand(
    npmCommand(),
    [
      "install",
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
      "--no-package-lock",
      `--registry=${registryUrl}`,
      "--loglevel=error",
    ],
    {
      cwd: consumer,
      env: { ...environment, npm_config_offline: "false" },
      label: "installing release candidate consumer",
    },
  );
}

function runConsumer(consumer, environment, artifact) {
  const output = runCommand(process.execPath, ["verify.mjs"], {
    cwd: consumer,
    env: environment,
    label: "running release candidate consumer",
  });
  const line = output
    .split(/\r?\n/u)
    .find((candidate) => candidate.startsWith("sytui-release-consumer: "));
  if (line === undefined) {
    throw new Error("release candidate consumer did not emit a receipt");
  }
  let receipt;
  try {
    receipt = JSON.parse(line.slice("sytui-release-consumer: ".length));
  } catch (error) {
    throw new Error("release candidate consumer emitted malformed receipt", { cause: error });
  }
  if (receipt.artifactDigest !== digestText(canonicalJson(artifact))) {
    throw new Error("release candidate consumer receipt is stale for the artifact");
  }
  return receipt;
}

export function runReleaseCandidate({ outputDirectory } = {}) {
  const { metadata, specManifest } = readReleaseInputs();
  const packageNames = metadata.packageSet.packageNames;
  const entries = packageEntries();
  assertPackageInventory(packageNames, entries);
  assertRuntimeDependencyGraph(packageNames, entries);
  const temporaryDirectory = createTemporaryDirectory();
  const packsDirectory = join(temporaryDirectory, "packs");
  const cacheDirectory = join(temporaryDirectory, "npm-cache");
  const userConfigPath = join(temporaryDirectory, "npmrc");
  mkdirSync(packsDirectory, { recursive: true });
  writeFileSync(userConfigPath, "# isolated SyTUI release-candidate configuration\n");
  const environment = commandEnvironment(cacheDirectory, userConfigPath);
  const tarballs = new Map();
  const packedManifests = new Map();
  let registryServer;
  try {
    for (const name of packageBuildOrder(packageNames, entries)) {
      const entry = entries.get(name);
      if (entry === undefined) throw new Error(`missing package metadata for ${name}`);
      runCommand(npmCommand(), ["run", "build", "--silent"], {
        cwd: entry.directory,
        env: environment,
        label: `building ${name}`,
      });
    }
    for (const name of packageNames) {
      const entry = entries.get(name);
      if (entry === undefined) throw new Error(`missing package metadata for ${name}`);
      const tarball = packDirectory(entry.directory, name, packsDirectory, environment);
      tarballs.set(name, tarball);
      const packed = readPackedMetadata(tarball.path, name, environment, runCommand);
      assertPackedEntryMetadata(name, entry.manifest, packed);
      packedManifests.set(name, packed);
    }
    const artifact = buildArtifactManifest({
      metadata,
      packageNames,
      packages: packageRecords(packageNames, entries, tarballs, packedManifests),
      specManifest,
    });
    validateReleaseCandidate(artifact, metadata, specManifest, entries);
    assertTarballMetadata(artifact, tarballs, environment);
    const mismatch = assertMismatchedArtifactRefused(artifact, metadata, specManifest, entries);
    const registryTarballs = new Map([...tarballs].map(([name, tarball]) => [name, tarball.path]));
    const registry = startLocalRegistry(temporaryDirectory, registryTarballs, entries);
    for (const [name, directory] of registry.externalPacks) {
      const packed = packDirectory(directory, name, packsDirectory, environment);
      addPackedExternalPackage(
        registry,
        name,
        packed.path,
        readJson(join(directory, "package.json")),
      );
    }
    registryServer = launchLocalRegistry(registry);
    const consumer = join(temporaryDirectory, "consumer");
    mkdirSync(consumer, { recursive: true });
    writeConsumer(consumer, packageNames, { artifact, tarballs });
    installConsumer(consumer, environment, registryServer.url);
    const packedManifestsByName = new Map(
      artifact.packages.map((record) => [record.name, record.metadata]),
    );
    assertInstalledRuntimeGraph(consumer, "sytui", packageNames, packedManifestsByName);
    const consumerReceipt = runConsumer(consumer, environment, artifact);
    const releaseReceipt = buildReleaseCandidateReceipt({
      artifact,
      consumer: consumerReceipt,
    });
    validateReleaseCandidateReceipt(releaseReceipt, artifact);
    if (outputDirectory !== undefined) {
      writeArtifact(outputDirectory, artifact, tarballs);
      writeReleaseCandidateReceipt(outputDirectory, releaseReceipt);
    }
    return Object.freeze({
      artifactDigest: digestText(canonicalJson(artifact)),
      consumerPackages: packageNames.length,
      consumerReceipt: releaseReceipt.receiptHash,
      integratedSoak: consumerReceipt.integratedSoak,
      mismatch,
      packageNames,
      specManifestDigest: specManifest.manifestDigest,
      specRevision: `${specManifest.contractId}:${specManifest.revision}`,
      status: "passed",
    });
  } finally {
    registryServer?.stop();
    removeTemporaryDirectory(temporaryDirectory);
  }
}

const outputDirectory = parseArguments(process.argv.slice(2));
if (process.argv[1] !== undefined && process.argv[1].endsWith("release-candidate-pack.mjs")) {
  try {
    const result = runReleaseCandidate({ outputDirectory: outputDirectory ?? undefined });
    process.stdout.write(`sytui-release-candidate: ${JSON.stringify(result)}\n`);
  } catch (error) {
    process.stderr.write(
      `sytui-release-candidate: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 1;
  }
}
