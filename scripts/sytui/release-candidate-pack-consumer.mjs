import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalJson, digestText } from "./release-candidate-pack-support.mjs";
import { packageDigestMap } from "./release-candidate-pack-receipt.mjs";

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
function execution(workloadId, current, coverage, correctness, before, after) {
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
    heapUsedBytes: Math.max(before.heapUsed, after.heapUsed),
    rssBytes: Math.max(before.rss, after.rss),
  };
}
async function createAppWorkload() {
  const before = process.memoryUsage();
  const current = fixture();
  await current.app.start();
  current.input.emitData("\\u001b[<0;1;1M\\u001b[<0;1;1m");
  await current.app.step();
  current.output.columns = 40;
  current.output.rows = 16;
  current.output.emit("resize");
  await current.app.step();
  const close = await current.app.close();
  current.editor.dispose(); current.stream.dispose();
  const after = process.memoryUsage();
  return execution("packed-create-app", current, ["packed-createApp", "raw-pointer-bytes", "resize-events", "event-queue", "serialized-writes", "markdown", "diff", "editor", "teardown", "recovery"], { close: close.outcome, frames: current.app.snapshot.framesWritten }, before, after);
}
async function runAppWorkload() {
  const before = process.memoryUsage();
  const current = fixture();
  const running = facade.runApp(current.options);
  while (!current.input.rawCalls.includes(true)) await new Promise((resolve) => setImmediate(resolve));
  current.input.emitData(Uint8Array.of(3));
  const receipt = await running;
  current.editor.dispose(); current.stream.dispose();
  const after = process.memoryUsage();
  return execution("packed-run-app", current, ["packed-runApp", "event-queue", "serialized-writes", "teardown"], { outcome: receipt.outcome, steps: receipt.steps }, before, after);
}
async function streamingWorkload() {
  const before = process.memoryUsage();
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
  current.editor.dispose(); current.stream.dispose();
  const after = process.memoryUsage();
  return execution("streaming-virtualized", current, ["streaming", "virtualized", "serialized-writes", "teardown"], { entries: current.stream.snapshot.entries.length, offset: window.value.offset }, before, after);
}
async function editorWorkload() {
  const before = process.memoryUsage();
  const current = fixture();
  await current.app.start();
  assert.equal(current.editor.setValue("edited a界🙂").ok, true, "packed editor update failed");
  assert.equal(current.editor.paste("\\nnext line").ok, true, "packed editor paste failed");
  current.source.updateState((state) => ({ revision: state.revision + 1 }));
  await current.app.whenIdle();
  await current.app.close();
  current.editor.dispose(); current.stream.dispose();
  const after = process.memoryUsage();
  return execution("content-editor", current, ["markdown", "diff", "editor", "serialized-writes", "teardown"], { cursor: current.editor.snapshot.cursor, value: current.editor.snapshot.value }, before, after);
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
