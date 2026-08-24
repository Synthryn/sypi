import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";

export const RELEASE_CANDIDATE_SCHEMA_VERSION = 1;
export const RELEASE_CANDIDATE_RECEIPT_SCHEMA_VERSION = 1;
export const NODE_ENGINE = ">=22 <25";
const NPM_COMMAND = process.platform === "win32" ? "npm.cmd" : "npm";
const ROOT = resolve(import.meta.dirname, "../..");

export function canonicalJson(value) {
  if (value === null || typeof value === "boolean" || typeof value === "string") {
    return JSON.stringify(value);
  }
  if (typeof value === "number") {
    const serialized = JSON.stringify(value);
    if (serialized === undefined) throw new Error("candidate number is not serializable");
    return serialized;
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (typeof value === "object") {
    const object = value;
    return `{${Object.keys(object)
      .toSorted()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(object[key])}`)
      .join(",")}}`;
  }
  throw new Error("candidate metadata must contain JSON values");
}

export function digestText(value) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

export function computeSpecManifestDigest(manifest) {
  const { manifestDigest: _ignored, ...payload } = manifest;
  return digestText(canonicalJson(payload));
}

export function sameJson(left, right) {
  return canonicalJson(left) === canonicalJson(right);
}

export function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

export function commandEnvironment(cacheDirectory, userConfigPath) {
  return {
    ...process.env,
    npm_config_audit: "false",
    npm_config_cache: cacheDirectory,
    npm_config_fund: "false",
    npm_config_loglevel: "error",
    npm_config_offline: "true",
    npm_config_progress: "false",
    npm_config_update_notifier: "false",
    npm_config_userconfig: userConfigPath,
  };
}

export function runCommand(command, args, options) {
  const result = spawnSync(command, args, {
    cwd: options.cwd,
    encoding: "utf8",
    env: options.env,
    stdio: ["ignore", "pipe", "pipe"],
    timeout: options.timeoutMs ?? 180_000,
    windowsHide: true,
  });
  if (result.error !== undefined) {
    throw new Error(`${options.label} failed: ${result.error.message}`, { cause: result.error });
  }
  if (result.status !== 0) {
    const output = [result.stdout, result.stderr]
      .filter((value) => typeof value === "string" && value.length > 0)
      .join("\n");
    throw new Error(
      `${options.label} failed with code ${String(result.status)}${output ? `\n${output}` : ""}`,
    );
  }
  return result.stdout;
}

export function createTemporaryDirectory() {
  return mkdtempSync(join(tmpdir(), "sytui-release-candidate-"));
}

export function packDirectory(directory, name, destination, environment) {
  const output = runCommand(
    NPM_COMMAND,
    ["pack", "--ignore-scripts", "--pack-destination", destination, "--json", "--loglevel=error"],
    { cwd: directory, env: environment, label: `packing ${name}` },
  );
  const records = JSON.parse(output);
  const filename = records[0]?.filename;
  if (typeof filename !== "string") throw new Error(`packing ${name} returned no tarball`);
  const tarball = join(destination, filename);
  if (!existsSync(tarball)) throw new Error(`packing ${name} did not create ${filename}`);
  const bytes = readFileSync(tarball);
  const digest = createHash("sha256").update(bytes).digest("hex");
  if (digest.length !== 64) throw new Error(`packing ${name} returned an invalid digest`);
  return Object.freeze({
    digest,
    filename,
    path: tarball,
  });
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

export function buildArtifactManifest({ metadata, specManifest, packageNames, packages }) {
  return {
    schemaVersion: RELEASE_CANDIDATE_SCHEMA_VERSION,
    channel: metadata.currentChannel,
    packageSet: expectedPackageSet(metadata),
    spec: {
      contractId: specManifest.contractId,
      revision: specManifest.revision,
      semanticHash: specManifest.semanticHash,
      manifestDigest: specManifest.manifestDigest,
    },
    packageNames,
    packages,
  };
}

export function writeArtifact(directory, artifact, tarballs) {
  mkdirSync(join(directory, "tarballs"), { recursive: true });
  writeFileSync(
    join(directory, "release-candidate.json"),
    `${JSON.stringify(artifact, null, 2)}\n`,
  );
  for (const record of artifact.packages) {
    const tarball = tarballs.get(record.name);
    if (tarball === undefined) throw new Error(`missing tarball for ${record.name}`);
    copyFileSync(tarball.path, join(directory, "tarballs", record.tarball.filename));
  }
}

export function writeReleaseCandidateReceipt(directory, receipt) {
  mkdirSync(directory, { recursive: true });
  writeFileSync(
    join(directory, "release-candidate-receipt.json"),
    `${JSON.stringify(receipt, null, 2)}\n`,
    { mode: 0o600 },
  );
}

const DEFAULT_PUBLICATION_IO = Object.freeze({
  mkdtemp: mkdtempSync,
  remove: rmSync,
  rename: renameSync,
});
const withCause = (message, cause) => new Error(message, { cause });

function cleanupPublicationPath(path, io) {
  try {
    io.remove(path, { force: true, recursive: true });
    return null;
  } catch (error) {
    return error;
  }
}

function publicationDestination(path) {
  try {
    const stats = lstatSync(path);
    if (!stats.isDirectory()) throw new Error(`candidate output is not a directory: ${path}`);
    return true;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return false;
    throw error;
  }
}

export function publishReleaseCandidate(directory, artifact, receipt, tarballs, ioOverrides = {}) {
  const output = resolve(directory);
  const parent = dirname(output);
  const name = basename(output);
  if (name.length === 0) throw new Error("release candidate output must be a child directory");
  mkdirSync(parent, { recursive: true });
  const io = { ...DEFAULT_PUBLICATION_IO, ...ioOverrides };
  const temporary = io.mkdtemp(join(parent, `.${name}.sytui-release-candidate-`));
  let backup;
  let backupOwned = false;
  let installed = false;
  let failure = null;
  try {
    writeArtifact(temporary, artifact, tarballs);
    writeReleaseCandidateReceipt(temporary, receipt);
    if (publicationDestination(output)) {
      backup = io.mkdtemp(join(parent, `.${name}.sytui-release-candidate-backup-`));
      const cleanupError = cleanupPublicationPath(backup, io);
      if (cleanupError !== null) throw withCause("candidate rollback setup failed", cleanupError);
      io.rename(output, backup);
      backupOwned = true;
    }
    io.rename(temporary, output);
    installed = true;
  } catch (cause) {
    failure = cause;
  }
  if (failure === null && backupOwned) {
    const cleanupError = cleanupPublicationPath(backup, io);
    if (cleanupError !== null) {
      failure = withCause(`candidate stale rollback retained at ${backup}`, cleanupError);
    } else backupOwned = false;
  }
  if (failure !== null && backupOwned) {
    let rollbackError = installed ? cleanupPublicationPath(output, io) : null;
    if (rollbackError === null) {
      installed = false;
      try {
        io.rename(backup, output);
        backupOwned = false;
      } catch (cause) {
        rollbackError = cause;
      }
    }
    if (rollbackError !== null) {
      failure = withCause(`rollback failed; previous output retained at ${backup}`, rollbackError);
    }
  }
  const backupCleanupError =
    backup !== undefined && !backupOwned ? cleanupPublicationPath(backup, io) : null;
  if (backupCleanupError !== null) {
    failure = withCause(`candidate rollback staging retained at ${backup}`, backupCleanupError);
  }
  const temporaryCleanupError = cleanupPublicationPath(temporary, io);
  if (failure !== null) {
    if (temporaryCleanupError !== null) failure = withCause("temporary retained", failure);
    throw failure;
  }
  if (temporaryCleanupError !== null) throw withCause("temporary retained", temporaryCleanupError);
}

export function removeTemporaryDirectory(directory) {
  rmSync(directory, { force: true, recursive: true });
}

export function npmCommand() {
  return NPM_COMMAND;
}

export function repositoryRoot() {
  return ROOT;
}
