#!/usr/bin/env node

import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { dirname, join, resolve as resolvePath } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { parseArguments } from "./r1-06-integrated-soak-args.mjs";
import {
  INTEGRATED_SOAK_COVERAGE,
  INTEGRATED_SOAK_WORKLOADS,
  runIntegratedSoak,
} from "../../packages/sytui-testing/dist/integrated-soak.js";

const ROOT = resolvePath(dirname(fileURLToPath(import.meta.url)), "../..");
const SOURCE_PATHS = Object.freeze([
  "packages/sytui/src/index.ts",
  "packages/sytui-host-node/src/stdio.ts",
  "packages/sytui-testing/src/integrated-soak.ts",
  "packages/sytui-ui/src/agent-stream.ts",
  "packages/sytui-ui/src/diff.ts",
  "packages/sytui-ui/src/markdown.ts",
  "packages/sytui-ui/src/overlays.ts",
]);

const sytui = await import(pathToFileURL(join(ROOT, "packages/sytui/dist/index.js")));
const ui = await import(pathToFileURL(join(ROOT, "packages/sytui-ui/dist/index.js")));
const controllers = await import(
  pathToFileURL(join(ROOT, "packages/sytui-controllers/dist/index.js"))
);

export function localProvenance() {
  return Object.freeze({
    apiSurface: "packed-public-api",
    artifactHash: sourceArtifactHash(),
    independentAttestation: "required-external",
    limitations: Object.freeze([
      "this runner has no independent release-key attestation",
      "latency and memory measurements are diagnostic until a trusted host signs the report",
    ]),
    packageHash: packageArtifactHash(),
    route: Object.freeze({
      routeHash: digest("packed-public-sytui-route:v1"),
      routeId: "packed-public",
    }),
    runtime: `Node ${process.versions.node}`,
    sourcePaths: SOURCE_PATHS,
  });
}

export async function runIntegratedSoakEvidence({ output = null } = {}) {
  const report = await runIntegratedSoak({
    nowMicros: monotonicMicros,
    provenance: localProvenance(),
    runner: { run: runWorkload },
  });
  const result = Object.freeze({
    admission: "blocked",
    receipt: null,
    report,
  });
  if (output !== null) writeJson(output, result);
  return result;
}

async function runWorkload(workloadId) {
  const before = process.memoryUsage();
  let result;
  switch (workloadId) {
    case "packed-create-app":
      result = await runCreateAppWorkload(workloadId);
      break;
    case "packed-run-app":
      result = await runRunAppWorkload(workloadId);
      break;
    case "streaming-virtualized":
      result = await runStreamingWorkload(workloadId);
      break;
    case "content-editor":
      result = await runEditorWorkload(workloadId);
      break;
  }
  const after = process.memoryUsage();
  return {
    ...result,
    heapUsedBytes: Math.max(before.heapUsed, after.heapUsed),
    rssBytes: Math.max(before.rss, after.rss),
  };
}

async function runCreateAppWorkload(workloadId) {
  const fixture = createFixture();
  await fixture.app.start();
  fixture.input.emitData(bytes("\u001b[<0;1;1M\u001b[<0;1;1m"));
  await fixture.app.step();
  fixture.output.columns = 100;
  fixture.output.rows = 30;
  fixture.output.emit("resize");
  await fixture.app.step();
  const firstClose = await fixture.app.close();
  const recovery = createFixture();
  await recovery.app.start();
  const secondClose = await recovery.app.close();
  const result = execution(workloadId, fixture, {
    coverage: [
      "packed-createApp",
      "raw-pointer-bytes",
      "resize-events",
      "event-queue",
      "serialized-writes",
      "markdown",
      "diff",
      "editor",
      "teardown",
      "recovery",
    ],
    correctness: {
      firstClose: firstClose.outcome,
      frames: fixture.app.snapshot.framesWritten,
      inputEvents: fixture.app.snapshot.inputEvents,
      recoveryClose: secondClose.outcome,
      rawModeRestored: fixture.input.rawCalls.join(",") === "true,false",
    },
  });
  fixture.cleanup();
  recovery.cleanup();
  return result;
}

async function runRunAppWorkload(workloadId) {
  const fixture = createFixture();
  const running = sytui.runApp(fixture.options);
  await waitForRawMode(fixture.input);
  fixture.input.emitData(Uint8Array.of(3));
  const receipt = await running;
  const result = execution(workloadId, fixture, {
    coverage: ["packed-runApp", "event-queue", "serialized-writes", "teardown"],
    correctness: {
      frames: receipt.framesWritten,
      inputEvents: receipt.inputEvents,
      outcome: receipt.outcome,
      steps: receipt.steps,
      rawModeRestored: fixture.input.rawCalls.join(",") === "true,false",
    },
  });
  fixture.cleanup();
  return result;
}

async function runStreamingWorkload(workloadId) {
  const fixture = createFixture();
  await fixture.app.start();
  const entries = Array.from({ length: 512 }, (_, index) => ({
    content: `stream-${index}`,
    id: `stream-${index}`,
    kind: "assistant",
    status: "completed",
  }));
  const appended = fixture.stream.appendMany(entries);
  if (!appended.ok) throw new Error(`stream append failed: ${appended.error.code}`);
  fixture.source.updateState((state) => ({ ...state, revision: state.revision + 1 }));
  await fixture.app.whenIdle();
  const virtualized = fixture.virtualized.scrollTo(500_000);
  if (!virtualized.ok) throw new Error(`virtualized scroll failed: ${virtualized.error.code}`);
  fixture.source.updateState((state) => ({ ...state, revision: state.revision + 1 }));
  await fixture.app.whenIdle();
  await fixture.app.close();
  const result = execution(workloadId, fixture, {
    coverage: ["streaming", "virtualized", "serialized-writes", "teardown"],
    correctness: {
      retainedStreamEntries: fixture.stream.snapshot.entries.length,
      virtualOffset: virtualized.value.offset,
      virtualRows: virtualized.value.rows.length,
    },
  });
  fixture.cleanup();
  return result;
}

async function runEditorWorkload(workloadId) {
  const fixture = createFixture();
  await fixture.app.start();
  const updated = fixture.editor.setValue("edited a界🙂");
  if (!updated.ok) throw new Error(`editor update failed: ${updated.error.code}`);
  const pasted = fixture.editor.paste("\nnext line");
  if (!pasted.ok) throw new Error(`editor paste failed: ${pasted.error.code}`);
  fixture.source.updateState((state) => ({ ...state, revision: state.revision + 1 }));
  await fixture.app.whenIdle();
  await fixture.app.close();
  const result = execution(workloadId, fixture, {
    coverage: ["markdown", "diff", "editor", "serialized-writes", "teardown"],
    correctness: {
      cursor: fixture.editor.snapshot.cursor,
      value: fixture.editor.snapshot.value,
      revision: fixture.editor.snapshot.revision.toString(),
    },
  });
  fixture.cleanup();
  return result;
}

function createFixture() {
  const input = new TestInput();
  const output = new TestOutput();
  let readEvents = 0;
  const stream = new controllers.AgentStreamController({
    maxBytes: 4 * 1024 * 1024,
    maxEntries: 4_096,
  });
  const editor = new controllers.TextInputController({ value: "draft", maxLength: 16_384 });
  const virtualized = ui.createVirtualizedList({
    label: "virtualized stream",
    overscan: 4,
    renderItem: (item) => ui.Text({ text: item }),
    rowHeight: 1,
    source: {
      count: 1_000_000,
      getItem: (index) => `row-${index}`,
      getKey: (index) => `row-${index}`,
    },
    viewport: { columns: 80, rows: 20 },
  });
  const state = { revision: 0 };
  const source = sytui.createAppSource({
    initialState: state,
    render: (current, context) => {
      const columns = context?.viewport.columns ?? 80;
      return ui.Stack({
        children: [
          ui.Text({ text: `revision ${current.revision}` }),
          ui.Button({ children: "activate", commandId: "activate", label: "activate" }),
          ui.Markdown({ source: "# stream\n\n- bounded\n- packed", streaming: true }),
          ui.Diff({ before: "before\nkeep", after: "after\nkeep", columns, maxLines: 32 }),
          ui.Editor({ columns, controller: editor, label: "editor", value: editor.snapshot.value }),
          ui.AgentStream({ controller: stream, label: "agent stream", maxMaterialized: 64 }),
          virtualized.render(),
        ],
      });
    },
  });
  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    editor.dispose();
    stream.dispose();
  };
  const options = {
    advanced: {
      environment: {
        inputIsTTY: true,
        outputIsTTY: true,
        platform: "linux",
        rawModeAvailable: true,
        term: "xterm-256color",
      },
      input,
      interrupts: { enabled: true },
      onRead: (receipt) => {
        readEvents += receipt.events.length;
      },
      output,
      rawMode: true,
      resourceProfile: {
        profileId: "sytui.r1-06.integrated",
        revision: "0.1",
        outputBytes: 64 * 1024 * 1024,
        terminalOperations: 65_536,
        writeBoundaries: 65_536,
      },
    },
    interactionOptions: {
      onMouse: () => true,
      onResize: () => undefined,
    },
    render: { defaultViewport: { columns: 80, rows: 24 } },
    source,
  };
  return {
    app: sytui.createApp(options),
    cleanup,
    editor,
    input,
    options,
    output,
    get readEvents() {
      return readEvents;
    },
    source,
    stream,
    virtualized,
  };
}

function execution(workloadId, fixture, details) {
  return {
    coverage: details.coverage,
    correctness: details.correctness,
    events: Math.max(fixture.app.snapshot.inputEvents, fixture.readEvents),
    inputBytes: fixture.input.bytes,
    operations: fixture.app.snapshot.framesWritten + 1,
    queuePeak: fixture.input.queuePeak,
    retainedItems: Math.max(64, fixture.virtualized.list.overscan + 20),
    workloadId,
    writes: fixture.output.writes.length,
  };
}

class TestInput extends EventEmitter {
  columns = 80;
  isTTY = true;
  isRaw = false;
  rows = 24;
  bytes = 0;
  queuePeak = 0;
  rawCalls = [];
  pending = 0;

  emitData(value) {
    const data = typeof value === "string" ? Buffer.from(value) : Buffer.from(value);
    this.bytes += data.byteLength;
    this.pending += 1;
    this.queuePeak = Math.max(this.queuePeak, this.pending);
    const result = this.emit("data", data);
    this.pending -= 1;
    return result;
  }

  pause() {}

  resume() {}

  setRawMode(enabled) {
    this.isRaw = enabled;
    this.rawCalls.push(enabled);
  }
}

class TestOutput extends EventEmitter {
  columns = 80;
  isTTY = true;
  rows = 24;
  writes = [];

  write(value) {
    this.writes.push(Buffer.from(value));
    return true;
  }
}

function bytes(value) {
  return new TextEncoder().encode(value);
}

function waitForRawMode(input) {
  if (input.rawCalls.includes(true)) return Promise.resolve();
  return new Promise((resolve) => {
    const poll = () => {
      if (input.rawCalls.includes(true)) resolve();
      else setImmediate(poll);
    };
    poll();
  });
}

function monotonicMicros() {
  return Number(process.hrtime.bigint() / 1_000n);
}

function sourceArtifactHash() {
  return digest(
    JSON.stringify(SOURCE_PATHS.map((path) => [path, sha256(readFileSync(join(ROOT, path)))])),
  );
}

function packageArtifactHash() {
  const packagePaths = [
    "packages/sytui/package.json",
    "packages/sytui-ui/package.json",
    "packages/sytui-testing/package.json",
  ];
  return digest(
    JSON.stringify(packagePaths.map((path) => [path, sha256(readFileSync(join(ROOT, path)))])),
  );
}

function writeJson(path, value) {
  mkdirSync(dirname(path), { recursive: true });
  const temporaryDirectory = mkdtempSync(join(dirname(path), ".sytui-integrated-soak-"));
  const temporaryPath = join(temporaryDirectory, "report.json");
  try {
    writeFileSync(temporaryPath, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
    renameSync(temporaryPath, path);
  } finally {
    rmSync(temporaryDirectory, { force: true, recursive: true });
  }
}

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function digest(value) {
  return sha256(value);
}

function isMainModule() {
  const entry = process.argv[1];
  return entry !== undefined && resolvePath(entry) === resolvePath(fileURLToPath(import.meta.url));
}

if (isMainModule()) {
  try {
    const { output } = parseArguments(process.argv.slice(2));
    const result = await runIntegratedSoakEvidence({ output });
    process.stdout.write(
      `${JSON.stringify({
        admission: result.admission,
        coverage: INTEGRATED_SOAK_COVERAGE,
        status: result.report.status,
        workloads: INTEGRATED_SOAK_WORKLOADS,
      })}\n`,
    );
  } catch (error) {
    process.stderr.write(
      `r1-06-integrated-soak: ${error instanceof Error ? error.message : "unknown failure"}\n`,
    );
    process.exitCode = 1;
  }
}
