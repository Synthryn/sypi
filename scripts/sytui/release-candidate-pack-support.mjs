import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";

export const RELEASE_CANDIDATE_SCHEMA_VERSION = 1;
export const NODE_ENGINE = ">=22 <25";
const DIGEST_PATTERN = /^[0-9a-f]{64}$/u;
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

export function validateReleaseCandidate(candidate, metadata, specManifest, entries) {
  if (candidate.schemaVersion !== RELEASE_CANDIDATE_SCHEMA_VERSION)
    throw new Error("release candidate schema version is unsupported");
  if (candidate.channel !== metadata.currentChannel)
    throw new Error("release candidate channel does not match release metadata");
  if (!sameJson(candidate.packageSet, expectedPackageSet(metadata)))
    throw new Error("release candidate package set metadata changed");
  if (!sameJson(candidate.packageNames, metadata.packageSet.packageNames))
    throw new Error("release candidate package inventory changed");
  const expectedSpec = {
    contractId: specManifest.contractId,
    revision: specManifest.revision,
    semanticHash: specManifest.semanticHash,
    manifestDigest: specManifest.manifestDigest,
  };
  if (!sameJson(candidate.spec, expectedSpec))
    throw new Error("release candidate spec identity or hash changed");
  if (
    !Array.isArray(candidate.packages) ||
    candidate.packages.length !== candidate.packageNames.length
  )
    throw new Error("release candidate package records are incomplete");
  const packageRecords = new Map();
  for (const record of candidate.packages) {
    if (typeof record?.name !== "string" || packageRecords.has(record.name))
      throw new Error("release candidate package records are not unique");
    const entry = entries.get(record.name);
    if (entry === undefined || !sameJson(record.metadata, entry.manifest))
      throw new Error(`release candidate metadata changed for ${record.name}`);
    if (
      record.metadata.version !== candidate.packageSet.version ||
      record.metadata.private !== true
    )
      throw new Error(`release candidate ${record.name} is outside the private version set`);
    if (record.metadata.engines?.node !== NODE_ENGINE)
      throw new Error(`release candidate ${record.name} has an unexpected Node engine`);
    for (const field of [
      "dependencies",
      "devDependencies",
      "optionalDependencies",
      "peerDependencies",
    ]) {
      for (const [dependency, version] of Object.entries(record.metadata[field] ?? {})) {
        if (dependency.startsWith("@sytui/") && version !== candidate.packageSet.version)
          throw new Error(`release candidate ${record.name} has a non-exact ${dependency} pin`);
      }
    }
    if (record.metadataDigest !== digestText(canonicalJson(record.metadata)))
      throw new Error(`release candidate metadata digest changed for ${record.name}`);
    if (!DIGEST_PATTERN.test(record.tarball?.sha256 ?? ""))
      throw new Error(`release candidate ${record.name} has an invalid tarball digest`);
    packageRecords.set(record.name, record);
  }
  if (packageRecords.size !== candidate.packageNames.length)
    throw new Error("release candidate package records omit a package");
  for (const name of candidate.packageNames) {
    if (!packageRecords.has(name)) throw new Error(`release candidate package missing ${name}`);
  }
  return Object.freeze({ packageCount: packageRecords.size, spec: expectedSpec });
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

export function removeTemporaryDirectory(directory) {
  rmSync(directory, { force: true, recursive: true });
}

export function writeConsumer(directory, packageNames) {
  const dependencies = Object.fromEntries(packageNames.map((name) => [name, "0.0.0"]));
  writeFileSync(
    join(directory, "package.json"),
    `${JSON.stringify({ name: "sytui-release-consumer", private: true, type: "module", dependencies }, null, 2)}\n`,
  );
  writeFileSync(join(directory, "verify.mjs"), consumerSource());
}

function consumerSource() {
  return `import assert from "node:assert/strict";
import * as facade from "sytui";
import * as ui from "sytui/ui";

assert.equal(typeof facade.createApp, "function");
assert.equal(typeof facade.createAppSource, "function");
assert.equal(typeof ui.Panel, "function");
assert.equal(typeof ui.Text, "function");
class Input {
  columns = 80;
  rows = 24;
  isTTY = true;
  isRaw = false;
  listeners = new Map();
  on(event, listener) { const values = this.listeners.get(event) ?? new Set(); values.add(listener); this.listeners.set(event, values); return this; }
  removeListener(event, listener) { this.listeners.get(event)?.delete(listener); return this; }
  pause() { return this; }
  resume() { return this; }
  setRawMode(value) { this.isRaw = value; return this; }
}
class Output {
  columns = 80;
  rows = 24;
  isTTY = true;
  writes = 0;
  listeners = new Map();
  on(event, listener) { const values = this.listeners.get(event) ?? new Set(); values.add(listener); this.listeners.set(event, values); return this; }
  removeListener(event, listener) { this.listeners.get(event)?.delete(listener); return this; }
  write() { this.writes += 1; return true; }
}
const input = new Input();
const output = new Output();
const source = facade.createAppSource({ initialState: "ready", render: (state) => ui.Panel({ label: "release consumer", children: [ui.Text({ text: state })] }) });
const app = facade.createApp({ advanced: { environment: { inputIsTTY: true, outputIsTTY: true, platform: "linux", rawModeAvailable: true, term: "xterm-256color" }, input, output, rawMode: true }, source });
const started = await app.start();
assert.equal(started.state, "active");
assert.ok(output.writes > 0);
const closed = await app.close();
assert.equal(closed.outcome, "closed");
assert.equal(app.snapshot.state, "closed");
process.stdout.write("sytui-release-consumer: public facade lifecycle passed\\n");
`;
}

export function npmCommand() {
  return NPM_COMMAND;
}

export function repositoryRoot() {
  return ROOT;
}
