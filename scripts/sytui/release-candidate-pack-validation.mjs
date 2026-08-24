import {
  NODE_ENGINE,
  RELEASE_CANDIDATE_SCHEMA_VERSION,
  canonicalJson,
  digestText,
  npmCommand,
  runCommand,
  sameJson,
} from "./release-candidate-pack-support.mjs";
import { basename, isAbsolute, relative, resolve, sep, win32 } from "node:path";

const DIGEST_PATTERN = /^[0-9a-f]{64}$/u;
const WINDOWS_DRIVE_PATH_PATTERN = /^[A-Za-z]:/u;

function invalidTarballFilename() {
  throw new Error("release candidate tarball filename must be a non-empty basename");
}

export function resolveTarballDestination(tarballsDirectory, filename) {
  if (
    typeof filename !== "string" ||
    filename.length === 0 ||
    filename === "." ||
    filename === ".." ||
    filename !== basename(filename) ||
    /[\\/]/u.test(filename) ||
    isAbsolute(filename) ||
    win32.isAbsolute(filename) ||
    WINDOWS_DRIVE_PATH_PATTERN.test(filename)
  ) {
    invalidTarballFilename();
  }
  const root = resolve(tarballsDirectory);
  const destination = resolve(root, filename);
  const relativeDestination = relative(root, destination);
  if (
    relativeDestination.length === 0 ||
    relativeDestination === ".." ||
    relativeDestination.startsWith(`..${sep}`) ||
    isAbsolute(relativeDestination) ||
    win32.isAbsolute(relativeDestination)
  ) {
    invalidTarballFilename();
  }
  return destination;
}

function expectedPackageSet(metadata) {
  return {
    version: metadata.packageSet.version,
    private: metadata.packageSet.private,
    nodeEngine: metadata.packageSet.nodeEngine,
    packageNames: metadata.packageSet.packageNames,
    internalDependencyPins: metadata.packageSet.internalDependencyPins,
  };
}

function expectedSpec(specManifest) {
  return {
    contractId: specManifest.contractId,
    revision: specManifest.revision,
    semanticHash: specManifest.semanticHash,
    manifestDigest: specManifest.manifestDigest,
  };
}

function validatePackageRecord(record, candidate, entries, packageRecords) {
  if (typeof record?.name !== "string" || packageRecords.has(record.name)) {
    throw new Error("release candidate package records are not unique");
  }
  const entry = entries.get(record.name);
  if (entry === undefined || !sameJson(record.metadata, entry.manifest)) {
    throw new Error(`release candidate metadata changed for ${record.name}`);
  }
  if (
    record.metadata.version !== candidate.packageSet.version ||
    record.metadata.private !== true
  ) {
    throw new Error(`release candidate ${record.name} is outside the private version set`);
  }
  if (record.metadata.engines?.node !== NODE_ENGINE) {
    throw new Error(`release candidate ${record.name} has an unexpected Node engine`);
  }
  for (const field of [
    "dependencies",
    "devDependencies",
    "optionalDependencies",
    "peerDependencies",
  ]) {
    for (const [dependency, version] of Object.entries(record.metadata[field] ?? {})) {
      if (dependency.startsWith("@sytui/") && version !== candidate.packageSet.version) {
        throw new Error(`release candidate ${record.name} has a non-exact ${dependency} pin`);
      }
    }
  }
  if (record.metadataDigest !== digestText(canonicalJson(record.metadata))) {
    throw new Error(`release candidate metadata digest changed for ${record.name}`);
  }
  resolveTarballDestination("tarballs", record.tarball?.filename);
  if (!DIGEST_PATTERN.test(record.tarball?.sha256 ?? "")) {
    throw new Error(`release candidate ${record.name} has an invalid tarball digest`);
  }
  packageRecords.set(record.name, record);
}

export function validateReleaseCandidate(candidate, metadata, specManifest, entries) {
  if (candidate.schemaVersion !== RELEASE_CANDIDATE_SCHEMA_VERSION) {
    throw new Error("release candidate schema version is unsupported");
  }
  if (candidate.channel !== metadata.currentChannel) {
    throw new Error("release candidate channel does not match release metadata");
  }
  if (!sameJson(candidate.packageSet, expectedPackageSet(metadata))) {
    throw new Error("release candidate package set metadata changed");
  }
  if (!sameJson(candidate.packageNames, metadata.packageSet.packageNames)) {
    throw new Error("release candidate package inventory changed");
  }
  const spec = expectedSpec(specManifest);
  if (!sameJson(candidate.spec, spec)) {
    throw new Error("release candidate spec identity or hash changed");
  }
  if (
    !Array.isArray(candidate.packages) ||
    candidate.packages.length !== candidate.packageNames.length
  ) {
    throw new Error("release candidate package records are incomplete");
  }
  const packageRecords = new Map();
  for (const record of candidate.packages) {
    validatePackageRecord(record, candidate, entries, packageRecords);
  }
  if (packageRecords.size !== candidate.packageNames.length) {
    throw new Error("release candidate package records omit a package");
  }
  for (const name of candidate.packageNames) {
    if (!packageRecords.has(name)) throw new Error(`release candidate package missing ${name}`);
  }
  return Object.freeze({ packageCount: packageRecords.size, spec });
}

export function installConsumer(consumer, environment, registryUrl) {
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

export function runConsumer(consumer, environment, artifact) {
  const output = runCommand(process.execPath, ["verify.mjs"], {
    cwd: consumer,
    env: environment,
    label: "running release candidate consumer",
  });
  const line = output
    .split(/\r?\n/u)
    .find((candidate) => candidate.startsWith("sytui-release-consumer: "));
  if (line === undefined) throw new Error("release candidate consumer did not emit a receipt");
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
