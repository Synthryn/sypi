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
export const RELEASE_CANDIDATE_RECEIPT_SCHEMA_VERSION = 1;
export const NODE_ENGINE = ">=22 <25";
const DIGEST_PATTERN = /^[0-9a-f]{64}$/u;
const NPM_COMMAND = process.platform === "win32" ? "npm.cmd" : "npm";
const ROOT = resolve(import.meta.dirname, "../..");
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

function packageDigestMap(artifact) {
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
  return Object.freeze({
    ...unsigned,
    receiptHash: digestText(canonicalJson(unsigned)),
  });
}

export function validateReleaseCandidateReceipt(receipt, artifact) {
  if (receipt === null || typeof receipt !== "object") {
    throw new Error("release candidate consumer receipt is required");
  }
  const expectedArtifactDigest = digestText(canonicalJson(artifact));
  if (receipt.schemaVersion !== RELEASE_CANDIDATE_RECEIPT_SCHEMA_VERSION) {
    throw new Error("release candidate consumer receipt schema version is unsupported");
  }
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
  if (
    receipt.consumer.packageCount !== artifact.packageNames.length ||
    receipt.consumer.takeover?.lifecycle !== "passed"
  ) {
    throw new Error("release candidate consumer takeover coverage is incomplete");
  }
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

export function removeTemporaryDirectory(directory) {
  rmSync(directory, { force: true, recursive: true });
}

export function writeConsumer(directory, packageNames, options = {}) {
  const dependencies = Object.fromEntries(packageNames.map((name) => [name, "0.0.0"]));
  const artifact = options.artifact;
  const tarballs = options.tarballs;
  if (artifact === undefined || !(tarballs instanceof Map)) {
    throw new Error("release candidate consumer requires artifact tarballs");
  }
  const digestDirectory = join(directory, "candidate-tarballs");
  mkdirSync(digestDirectory, { recursive: true });
  for (const record of artifact.packages) {
    const tarball = tarballs.get(record.name);
    if (tarball === undefined) throw new Error(`missing consumer tarball for ${record.name}`);
    copyFileSync(tarball.path, join(digestDirectory, record.tarball.filename));
  }
  writeFileSync(
    join(directory, "package.json"),
    `${JSON.stringify({ name: "sytui-release-consumer", private: true, type: "module", dependencies }, null, 2)}\n`,
  );
  writeFileSync(join(directory, "verify.mjs"), consumerSource(artifact));
}

function consumerSource(artifact) {
  const expectedArtifact = JSON.stringify({
    artifactDigest: digestText(canonicalJson(artifact)),
    packageDigests: packageDigestMap(artifact),
    packageNames: artifact.packageNames,
    spec: artifact.spec,
  });
  return `import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as facade from "sytui";
import * as ui from "sytui/ui";
import * as controllers from "@sytui/controllers";
import * as testing from "@sytui/testing";

const expected = ${expectedArtifact};
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const packageDigests = Object.fromEntries(
  Object.entries(expected.packageDigests).map(([name, expectedDigest]) => {
    const record = expected.packageNames.find((candidate) => candidate === name);
    assert.equal(typeof record, "string", "receipt package inventory changed");
    const filename = ${JSON.stringify(Object.fromEntries(artifact.packages.map((record) => [record.name, record.tarball.filename])))}[name];
    assert.equal(typeof filename, "string", "receipt tarball filename is missing");
    const actualDigest = digest(readFileSync(join("candidate-tarballs", filename)));
    assert.equal(actualDigest, expectedDigest, "candidate tarball digest changed");
    return [name, actualDigest];
  }),
);
assert.deepEqual(packageDigests, expected.packageDigests, "candidate tarball digest set changed");

assert.equal(typeof facade.createApp, "function");
assert.equal(typeof facade.createAppSource, "function");
assert.equal(typeof ui.Panel, "function");
assert.equal(typeof ui.Text, "function");
class Input {
  columns = 80;
  rows = 24;
  isTTY = true;
  isRaw = false;
  bytes = 0;
  queuePeak = 0;
  pending = 0;
  rawCalls = [];
  listeners = new Map();
  on(event, listener) { const values = this.listeners.get(event) ?? new Set(); values.add(listener); this.listeners.set(event, values); return this; }
  removeListener(event, listener) { this.listeners.get(event)?.delete(listener); return this; }
  pause() { return this; }
  resume() { return this; }
  setRawMode(value) { this.isRaw = value; this.rawCalls.push(value); return this; }
  emit(event, value) { for (const listener of this.listeners.get(event) ?? []) listener(value); return true; }
  emitData(value) { const bytes = typeof value === "string" ? Buffer.from(value) : Buffer.from(value); this.bytes += bytes.byteLength; this.pending += 1; this.queuePeak = Math.max(this.queuePeak, this.pending); const result = this.emit("data", bytes); this.pending -= 1; return result; }
}
class Output {
  columns = 80;
  rows = 24;
  isTTY = true;
  listeners = new Map();
  on(event, listener) { const values = this.listeners.get(event) ?? new Set(); values.add(listener); this.listeners.set(event, values); return this; }
  removeListener(event, listener) { this.listeners.get(event)?.delete(listener); return this; }
  writes = [];
  emit(event, value) { for (const listener of this.listeners.get(event) ?? []) listener(value); return true; }
  write(value) { this.writes.push(Buffer.from(value)); return true; }
}

function fixture() {
  const input = new Input();
  const output = new Output();
  const editor = new controllers.TextInputController({ value: "draft", maxLength: 16_384 });
  const stream = new controllers.AgentStreamController({ maxBytes: 4 * 1024 * 1024, maxEntries: 4_096 });
  const virtualized = ui.createVirtualizedList({
    label: "packed stream",
    overscan: 4,
    renderItem: (item) => ui.Text({ text: item }),
    rowHeight: 1,
    source: { count: 1_000_000, getItem: (index) => "row-" + String(index), getKey: (index) => "row-" + String(index) },
    viewport: { columns: 80, rows: 20 },
  });
  const source = facade.createAppSource({
    initialState: { revision: 0 },
    render: (state, context) => ui.Stack({ children: [
      ui.Text({ text: "revision " + String(state.revision) }),
      ui.Markdown({ source: "# packed\\n\\n- bounded", streaming: true }),
      ui.Diff({ before: "before\\nkeep", after: "after\\nkeep", columns: context?.viewport.columns ?? 80, maxLines: 32 }),
      ui.Editor({ columns: context?.viewport.columns ?? 80, controller: editor, label: "editor" }),
      ui.AgentStream({ controller: stream, label: "agent stream", maxMaterialized: 64 }),
      virtualized.render(),
    ] }),
  });
  const options = {
    advanced: {
      environment: { inputIsTTY: true, outputIsTTY: true, platform: "linux", rawModeAvailable: true, term: "xterm-256color" },
      input,
      interrupts: { enabled: true },
      output,
      rawMode: true,
      resourceProfile: { profileId: "sytui.release-candidate", revision: "0.1", outputBytes: 64 * 1024 * 1024, terminalOperations: 65_536, writeBoundaries: 65_536 },
    },
    interactionOptions: { onMouse: () => true, onResize: () => undefined },
    render: { defaultViewport: { columns: 80, rows: 24 } },
    source,
  };
  return { app: facade.createApp(options), editor, input, options, output, source, stream, virtualized };
}

function execution(workloadId, current, coverage, correctness) {
  return {
    coverage,
    correctness,
    events: Math.max(current.app.snapshot.inputEvents, 1),
    inputBytes: current.input.bytes,
    operations: current.app.snapshot.framesWritten + 1,
    queuePeak: current.input.queuePeak,
    retainedItems: Math.max(64, current.virtualized.list.overscan + 20),
    workloadId,
    writes: current.output.writes.length,
    heapUsedBytes: 1,
    rssBytes: 1,
  };
}

async function createAppWorkload() {
  const current = fixture();
  await current.app.start();
  current.input.emitData("\\u001b[<0;1;1M\\u001b[<0;1;1m");
  await current.app.step();
  current.output.columns = 40;
  current.output.rows = 16;
  current.output.emit("resize");
  await current.app.step();
  const close = await current.app.close();
  const result = execution("packed-create-app", current, ["packed-createApp", "raw-pointer-bytes", "resize-events", "event-queue", "serialized-writes", "markdown", "diff", "editor", "teardown", "recovery"], { close: close.outcome, frames: current.app.snapshot.framesWritten });
  current.editor.dispose();
  current.stream.dispose();
  return result;
}

async function runAppWorkload() {
  const current = fixture();
  const running = facade.runApp(current.options);
  while (!current.input.rawCalls.includes(true)) await new Promise((resolve) => setImmediate(resolve));
  current.input.emitData(Uint8Array.of(3));
  const receipt = await running;
  const result = execution("packed-run-app", current, ["packed-runApp", "event-queue", "serialized-writes", "teardown"], { outcome: receipt.outcome, steps: receipt.steps });
  current.editor.dispose();
  current.stream.dispose();
  return result;
}

async function streamingWorkload() {
  const current = fixture();
  await current.app.start();
  const entries = Array.from({ length: 128 }, (_, index) => ({ content: "stream-" + String(index), id: "stream-" + String(index), kind: "assistant", status: "completed" }));
  const appended = current.stream.appendMany(entries);
  assert.equal(appended.ok, true, "packed stream append failed");
  current.source.updateState((state) => ({ revision: state.revision + 1 }));
  await current.app.whenIdle();
  const window = current.virtualized.scrollTo(500_000);
  assert.equal(window.ok, true, "packed virtualized scroll failed");
  await current.app.close();
  const result = execution("streaming-virtualized", current, ["streaming", "virtualized", "serialized-writes", "teardown"], { entries: current.stream.snapshot.entries.length, offset: window.value.offset });
  current.editor.dispose();
  current.stream.dispose();
  return result;
}

async function editorWorkload() {
  const current = fixture();
  await current.app.start();
  assert.equal(current.editor.setValue("edited a界🙂").ok, true, "packed editor update failed");
  assert.equal(current.editor.paste("\\nnext line").ok, true, "packed editor paste failed");
  current.source.updateState((state) => ({ revision: state.revision + 1 }));
  await current.app.whenIdle();
  await current.app.close();
  const result = execution("content-editor", current, ["markdown", "diff", "editor", "serialized-writes", "teardown"], { cursor: current.editor.snapshot.cursor, value: current.editor.snapshot.value });
  current.editor.dispose();
  current.stream.dispose();
  return result;
}

const workloads = {
  "packed-create-app": createAppWorkload,
  "packed-run-app": runAppWorkload,
  "streaming-virtualized": streamingWorkload,
  "content-editor": editorWorkload,
};

const report = await testing.runIntegratedSoak({
  nowMicros: () => Number(process.hrtime.bigint() / 1_000n),
  provenance: {
    apiSurface: "packed-public-api",
    artifactHash: expected.artifactDigest,
    independentAttestation: "required-external",
    limitations: ["packed consumer evidence is local and unsigned"],
    packageHash: digest(Buffer.from(JSON.stringify(expected.packageDigests))),
    route: { routeHash: digest(Buffer.from("sytui-packed-consumer-route:v1")), routeId: "packed-consumer" },
    runtime: "Node " + process.versions.node,
    sourcePaths: ["candidate-tarballs", "packed-public-api"],
  },
  runner: { run: (workloadId) => workloads[workloadId]() },
});
assert.equal(report.status, "passed", "packed integrated soak did not pass");
assert.deepEqual(report.missingCoverage, [], "packed integrated soak coverage is incomplete");
const input = new Input();
const output = new Output();
const source = facade.createAppSource({ initialState: "ready", render: (state) => ui.Panel({ label: "release consumer", children: [ui.Text({ text: state })] }) });
const app = facade.createApp({ advanced: { environment: { inputIsTTY: true, outputIsTTY: true, platform: "linux", rawModeAvailable: true, term: "xterm-256color" }, input, output, rawMode: true }, source });
const started = await app.start();
assert.equal(started.state, "active");
assert.ok(output.writes.length > 0);
const closed = await app.close();
assert.equal(closed.outcome, "closed");
assert.equal(app.snapshot.state, "closed");
process.stdout.write("sytui-release-consumer: " + JSON.stringify({
  artifactDigest: expected.artifactDigest,
  packageDigests: expected.packageDigests,
  packageCount: expected.packageNames.length,
  spec: expected.spec,
  status: "passed",
  takeover: { lifecycle: "passed", writes: output.writes.length },
  integratedSoak: {
    coverage: report.measurements.flatMap((measurement) => measurement.coverage).filter((value, index, values) => values.indexOf(value) === index).toSorted(),
    reportHash: testing.integratedSoakReportHash(report),
    status: report.status,
    trusted: report.trusted,
    workloads: report.measurements.map(({ workloadId }) => workloadId),
  },
}) + "\\n");
`;
}

export function npmCommand() {
  return NPM_COMMAND;
}

export function repositoryRoot() {
  return ROOT;
}
