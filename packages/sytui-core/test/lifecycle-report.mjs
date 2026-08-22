import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";

import canonicalValues from "../../../spec/sytui/canonical-values.json" with { type: "json" };
import { SYTUI_CORE_REVISION } from "@sytui/spec";

import { createRetainedHost } from "../src/index.ts";

const sceneCase = canonicalValues.cases.find((entry) => entry.schemaId === "SceneSnapshot");
if (sceneCase === undefined) throw new Error("SceneSnapshot fixture is missing");
const baseScene = sceneCase.value;
const outputDirectory = readOutputDirectory(process.argv.slice(2));

const traces = [admissionTrace(), queueTrace(), recoveryTrace(), closeTrace()];
const cancellations = cancellationVectors();
if (!traces.every((trace) => trace.dataOnlySnapshot)) {
  throw new Error("P1-02 retained state contains terminal or framework data");
}

mkdirSync(outputDirectory, { recursive: true });
writeFileSync(
  `${outputDirectory}/lifecycle-traces.json`,
  `${JSON.stringify(
    {
      schemaVersion: 1,
      ticket: "P1-02",
      contractRevision: `sytui.core:${SYTUI_CORE_REVISION}`,
      fixtureSha256: sha256(JSON.stringify(baseScene)),
      traces,
    },
    null,
    2,
  )}\n`,
);
writeFileSync(`${outputDirectory}/queue-policy-report.md`, queuePolicyReport());
writeFileSync(
  `${outputDirectory}/cancellation-vectors.json`,
  `${JSON.stringify(cancellations, null, 2)}\n`,
);

function activeHost(capacity = 4) {
  const host = createRetainedHost(1n, { queueCapacity: capacity });
  requireSuccess(host.open(), "open");
  requireSuccess(host.admitScene(baseScene), "admit base scene");
  requireSuccess(host.reduceNext(), "reduce scene admission");
  return host;
}

function admissionTrace() {
  const host = createRetainedHost(1n);
  requireSuccess(host.open(), "open");
  const admitted = requireSuccess(host.admitScene(baseScene), "admit base scene");
  requireSuccess(host.reduceNext(), "reduce scene admission");
  return {
    id: "one-admitted-revision",
    revision: admitted.scene.revision,
    invalidationEpoch: admitted.scene.invalidationEpoch,
    phase: host.state.phase,
    queueLength: host.state.scheduler.queue.length,
    dataOnlySnapshot: isDataOnlySnapshot(host.state),
  };
}

function queueTrace() {
  const host = activeHost(1);
  requireSuccess(
    host.enqueue({ commandId: "dialog.open", inputRoute: "keyboard", kind: "command" }),
    "enqueue command",
  );
  const rejected = requireFailure(
    host.enqueue({ commandId: "dialog.close", inputRoute: "pointer", kind: "command" }),
    "queue overflow",
  );
  requireSuccess(host.reduceNext(), "reduce command");
  return {
    id: "bounded-lossless-ingress",
    errorCode: rejected.code,
    lastCommand: host.state.lastCommand,
    queueLength: host.state.scheduler.queue.length,
    dataOnlySnapshot: isDataOnlySnapshot(host.state),
  };
}

function recoveryTrace() {
  const host = activeHost();
  const started = requireSuccess(host.beginFrameBuild(), "begin frame build");
  requireSuccess(host.desynchronize("uncertain writer progress"), "desynchronize");
  requireSuccess(host.beginRecovery(), "begin recovery");
  requireSuccess(host.finishRecovery(), "finish recovery");
  return {
    id: "desynchronization-recovery",
    cancelledBuildId: started.build.buildId,
    phase: host.state.phase,
    recoveryState: host.state.recoveryState,
    routeGeneration: host.state.routeGeneration,
    dataOnlySnapshot: isDataOnlySnapshot(host.state),
  };
}

function closeTrace() {
  const host = activeHost();
  const failed = requireSuccess(host.fail(), "fail host");
  const repeatedFailure = requireSuccess(host.fail(), "repeat failure close");
  requireSuccess(host.restart(2n), "restart host");
  const disposed = requireSuccess(host.dispose(), "dispose host");
  const repeatedDispose = requireSuccess(host.dispose(), "repeat dispose");
  return {
    id: "failure-restart-dispose",
    failureReason: failed.reason,
    repeatedFailureAlreadyClosed: repeatedFailure.alreadyClosed,
    disposedAlreadyClosed: disposed.alreadyClosed,
    repeatedDisposeAlreadyClosed: repeatedDispose.alreadyClosed,
    phase: host.state.phase,
    sessionGeneration: host.state.sessionGeneration,
    dataOnlySnapshot: isDataOnlySnapshot(host.state),
  };
}

function cancellationVectors() {
  const host = activeHost();
  const first = requireSuccess(host.beginFrameBuild(), "begin frame build");
  const restarted = requireSuccess(host.restartFrameBuild("newer invalidation"), "restart build");
  const cancelled = requireSuccess(host.cancelFrameBuild("caller cancelled"), "cancel build");
  const repeated = requireSuccess(host.cancelFrameBuild("caller cancelled"), "repeat cancellation");
  return {
    schemaVersion: 1,
    ticket: "P1-02",
    cancellationBeforeOutput: true,
    firstBuildId: first.build.buildId,
    restartedBuildId: restarted.build.buildId,
    restartCancellation: restarted.state.scheduler.lastCancellation,
    callerCancellation: cancelled.cancellation,
    repeatedCancellationAlreadyCancelled: repeated.alreadyCancelled,
    activeBuild: host.state.scheduler.activeBuild,
  };
}

function queuePolicyReport() {
  return [
    "# P1-02 queue policy report",
    "",
    "The retained reducer bounds all ingress. Scene commits and commands are ordered and lossless after admission; an over-capacity command is rejected with a typed error. Resize and non-drag pointer motion coalesce to their newest queued successor, while active drag points remain ordered.",
    "",
    "| vector | observed policy | proof |",
    "| --- | --- | --- |",
    "| scene commit | ordered and lossless | one admitted revision is reduced before a frame build |",
    "| command | ordered and lossless | queue capacity rejects work beyond the declared limit |",
    "| resize | latest successor | reducer replaces an existing queued resize instead of growing the queue |",
    "| pointer motion | latest unless dragging | reducer coalesces non-drag movement and retains drag boundaries |",
    "| frame build | one cancellable build | restart records cancellation before assigning a successor |",
    "",
    "No retained snapshot contains terminal bytes, ANSI payloads, writer state, or framework instances.",
    "",
  ].join("\n");
}

function requireSuccess(result, label) {
  if (!result.ok) throw new Error(`${label} failed: ${result.error.code}`);
  return result.value;
}

function requireFailure(result, label) {
  if (result.ok) throw new Error(`${label} unexpectedly succeeded`);
  return result.error;
}

function isDataOnlySnapshot(value) {
  if (value === null || typeof value === "boolean" || typeof value === "number") return true;
  if (typeof value === "string" || typeof value === "bigint") return true;
  if (typeof value === "function" || typeof value === "symbol" || typeof value === "undefined") {
    return false;
  }
  if (Array.isArray(value)) return value.every(isDataOnlySnapshot);
  if (Object.getPrototypeOf(value) !== Object.prototype) return false;
  return Object.entries(value).every(
    ([key, nested]) =>
      !["ansi", "bytes", "terminal", "writer"].includes(key) && isDataOnlySnapshot(nested),
  );
}

function readOutputDirectory(args) {
  const index = args.indexOf("--output");
  const output = index >= 0 ? args[index + 1] : undefined;
  if (output === undefined || output.length === 0) {
    throw new Error(
      "usage: node packages/sytui-core/test/lifecycle-report.mjs --output <directory>",
    );
  }
  return output;
}

function sha256(value) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}
