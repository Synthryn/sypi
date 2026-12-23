import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  readdirSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const CASE = "packed tool-output workflow retrieves bounded original ranges without replay";
const matchedCost = process.env["SYPI_MATCHED_TASK_COST"] === "1";
const sourceRoot = realpathSync(fileURLToPath(new URL("../../../", import.meta.url)));
const sampleSource = fileURLToPath(new URL("tool-output-sample.mjs", import.meta.url));
const checkoutRoot = sourceRoot.includes(`${sep}.worktrees${sep}`)
  ? sourceRoot.split(`${sep}.worktrees${sep}`)[0]
  : sourceRoot;
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const errorText = (error) => (error instanceof Error ? error.message : String(error));
const within = (root, path) => {
  const name = relative(root, path);
  return name === "" || (!name.startsWith(`..${sep}`) && name !== ".." && !isAbsolute(name));
};

function makeFixtureWritable(root) {
  chmodSync(root, 0o700);
  for (const entry of readdirSync(root, { withFileTypes: true }))
    if (entry.isDirectory()) makeFixtureWritable(join(root, entry.name));
}

function selectedCount(name, fallback, minimum, maximum) {
  const value = process.env[name];
  if (value === undefined) return fallback;
  assert.match(value, /^(?:0|[1-9]\d*)$/u, `${name} must be an integer`);
  const count = Number(value);
  assert.ok(
    Number.isSafeInteger(count) && count >= minimum && count <= maximum,
    `${name} is out of bounds`,
  );
  return count;
}

async function runSample(index, phase, root, temporary, launchedSamples, cancelAt) {
  const directory = join(temporary, `run-${index}`);
  mkdirSync(directory, { mode: 0o700 });
  const home = join(directory, "home");
  mkdirSync(home, { mode: 0o700 });
  const reportPath = join(directory, "sample-report.json");
  const sample = {
    index,
    phase,
    cancelAt: cancelAt ?? null,
    argv: [process.execPath, "--max-old-space-size=128", sampleSource],
    failures: [],
    pid: null,
    report: null,
    exit: null,
    exitObserved: false,
    childClosed: false,
    stderrEof: false,
    ipcDisconnected: false,
    signals: [],
    processGroup: { status: "unknown", reason: "no process-group census" },
    descendants: { status: "unknown", reason: "direct child lifecycle only" },
    cancelRequested: false,
    stderr: "",
  };
  const child = spawn(process.execPath, ["--max-old-space-size=128", sampleSource], {
    cwd: directory,
    detached: false,
    env: {
      HOME: home,
      TMPDIR: directory,
      LC_ALL: "C",
      TZ: "UTC",
      SYPI_PACKED_ROOT: root,
      SYPI_TOOL_OUTPUT_DIRECTORY: directory,
      SYPI_TOOL_OUTPUT_REPORT: reportPath,
      ...(matchedCost ? { SYPI_MATCHED_TASK_COST: "1" } : {}),
      ...(process.env["SYPI_REDUCER_RETRIEVE"] === "1" ? { SYPI_REDUCER_RETRIEVE: "1" } : {}),
      ...(process.env["SYPI_REDUCER_PACKAGE"] && phase !== "core"
        ? { SYPI_REDUCER_PACKAGE: process.env["SYPI_REDUCER_PACKAGE"] }
        : {}),
    },
    stdio: ["ignore", "ignore", "pipe", "ipc"],
  });
  launchedSamples.push(sample);
  sample.pid = child.pid ?? null;
  const fail = (error) => sample.failures.push(errorText(error).slice(0, 4096));
  let ready = false;
  let cancellationSent = false;
  child.stderr.on("data", (bytes) => {
    sample.stderr = (sample.stderr + bytes.toString()).slice(0, 4096);
  });
  child.stderr.on("end", () => {
    sample.stderrEof = true;
  });
  child.on("disconnect", () => {
    sample.ipcDisconnected = true;
  });
  child.on("exit", (code, signal) => {
    sample.exitObserved = true;
    sample.exit = { code, signal };
  });
  child.on("error", fail);
  child.on("message", (message) => {
    try {
      if (message?.kind === "ready") {
        assert.equal(message.pid, child.pid);
        assert.equal(ready, false, "duplicate sample readiness");
        assert.equal(sample.exitObserved, false, "sample exited before readiness");
        assert.equal(child.connected, true, "sample IPC unavailable");
        ready = true;
        child.send({ kind: "run", cancelAt }, (error) => {
          if (error) fail(error);
        });
      } else if (message?.kind === "acquisition-started") {
        assert.equal(cancelAt, message.resource, "unexpected acquisition cancellation barrier");
        assert.equal(cancellationSent, false, "duplicate acquisition cancellation barrier");
        assert.equal(ready, true, "sample acquisition started before readiness");
        assert.equal(sample.exitObserved, false, "sample exited before cancellation");
        assert.equal(child.connected, true, "sample IPC unavailable for cancellation");
        cancellationSent = true;
        sample.cancelRequested = true;
        child.send({ kind: "cancel" }, (error) => {
          if (error) fail(error);
        });
      } else if (message?.kind === "result") {
        assert.equal(sample.report, null, "duplicate sample result");
        assert.ok(
          Buffer.byteLength(JSON.stringify(message.report)) <= 262_144,
          "sample report exceeds bound",
        );
        assert.equal(message.report.pid, child.pid);
        sample.report = message.report;
      } else throw new Error("unknown sample IPC message");
    } catch (error) {
      fail(error);
    }
  });
  const closePromise = new Promise((resolve) =>
    child.once("close", (code, signal) => {
      sample.childClosed = true;
      if (!sample.exitObserved) sample.exit = { code, signal };
      resolve(true);
    }),
  );
  const timers = [];
  const terminate = (signal) => {
    if (
      sample.childClosed ||
      sample.exitObserved ||
      child.exitCode !== null ||
      child.signalCode !== null
    )
      return;
    try {
      const sent = child.kill(signal);
      sample.signals.push({ signal, sent });
      if (!sent) fail(new Error(`sample ${signal} was not sent`));
    } catch (error) {
      fail(new Error(`sample ${signal}: ${errorText(error)}`));
    }
  };
  const childDeadlineMs = 50_000;
  timers.push(
    setTimeout(() => {
      if (sample.childClosed) return;
      fail(new Error(`sample exceeded ${childDeadlineMs / 1000}-second child deadline`));
      try {
        if (!sample.exitObserved && child.connected)
          child.send({ kind: "cancel" }, (error) => {
            if (error) fail(error);
          });
      } catch (error) {
        fail(error);
      }
    }, childDeadlineMs),
  );
  timers.push(setTimeout(() => terminate("SIGTERM"), childDeadlineMs + 2_000));
  timers.push(setTimeout(() => terminate("SIGKILL"), childDeadlineMs + 4_000));
  let timeout;
  const reaped = await Promise.race([
    closePromise,
    // oxlint-disable-next-line test-quality/no-real-sleep -- a hung benchmark child gives no event, so only a deadline ends the sample
    new Promise((resolve) => {
      timeout = setTimeout(() => resolve(false), childDeadlineMs + 5_000);
    }),
  ]);
  clearTimeout(timeout);
  for (const timer of timers) clearTimeout(timer);
  if (!reaped) {
    fail(new Error("sample close/reap unavailable within deadline; ownership retained"));
  }
  try {
    assert.equal(reaped, true, "sample child was not reaped");
    assert.equal(sample.exitObserved, true, "sample exit was not observed");
    assert.equal(sample.stderrEof, true, "sample stderr EOF was not observed");
    assert.equal(sample.ipcDisconnected, true, "sample IPC disconnect was not observed");
  } catch (error) {
    fail(error);
  }
  if (!sample.report) fail(new Error("sample returned no measured report"));
  if (sample.exit?.code !== 0 || sample.exit?.signal !== null)
    fail(new Error("sample child did not exit successfully"));
  if (sample.report && existsSync(reportPath)) {
    try {
      assert.deepEqual(JSON.parse(readFileSync(reportPath, "utf8")), sample.report);
    } catch (error) {
      fail(new Error(`external sample report mismatch: ${errorText(error)}`));
    }
  } else fail(new Error("external sample report unavailable"));
  return sample;
}

function verifyInputs(manifest, root) {
  const entries = Object.entries(manifest);
  assert.ok(entries.length > 0, "empty packed input manifest");
  for (const [path, digest] of entries) {
    assert.ok(isAbsolute(path) && within(root, path), "manifest input outside packed root");
    assert.match(digest, /^[a-f0-9]{64}$/u);
    const physicalPath = realpathSync(path);
    assert.ok(within(root, physicalPath), "manifest symlink escapes packed root");
    assert.equal(hash(readFileSync(physicalPath)), digest, `packed input changed: ${path}`);
  }
  return entries.length;
}

function verifySample(sample) {
  const measured = sample.report;
  assert.ok(measured, `run ${sample.index} has no report`);
  assert.deepEqual(sample.failures, [], `run ${sample.index} harness failures`);
  assert.deepEqual(measured.failures, [], `run ${sample.index} workload failures`);
  assert.equal(measured.status, "complete");
  assert.equal(sample.childClosed, true, `run ${sample.index} child close was not observed`);
  assert.equal(sample.stderrEof, true);
  assert.equal(sample.ipcDisconnected, true);
  assert.equal(sample.processGroup.status, "unknown");
  assert.equal(sample.descendants.status, "unknown");
  assert.equal(measured.case, CASE);
  assert.equal(measured.fixture.seed, 376);
  assert.equal(measured.fixture.version, "e06-tool-output-v2");
  assert.ok(measured.fixture.diagnosticOffset > 4096);
  assert.equal(measured.taskOutcome.diagnosticReachedProvider, true);
  assert.equal(measured.fixture.utf8Bytes, 32_768);
  assert.match(measured.fixture.sha256, /^[a-f0-9]{64}$/u);
  for (const resource of ["application", "connection", "journal"])
    assert.deepEqual(measured.cleanup[resource], { acquired: true, status: "closed" });
  assert.equal(
    measured.counts.providerRequests,
    matchedCost ? 4 : process.env["SYPI_REDUCER_RETRIEVE"] === "1" ? 3 : 2,
  );
  if (matchedCost) {
    assert.deepEqual(measured.taskCost, {
      requests: 4,
      failed: 1,
      auxiliary: 1,
      retries: 1,
      inputTokens: 154,
      outputTokens: 22,
      outcome: "success",
      monetaryCost: "unknown",
    });
    assert.equal(measured.taskRequests.length, 4);
  }
  if (process.env["SYPI_REDUCER_RETRIEVE"] === "1")
    assert.deepEqual(measured.reducer.modelRetrieval, {
      status: "available",
      exactBytes: 8192,
      afterSourceDeletion: true,
      producerReplayed: false,
    });
  assert.ok(measured.counts.producerOpens > 0);
  assert.equal(measured.original.exactReconstruction, true);
  assert.equal(measured.original.provenanceConsistent, true);
  assert.ok(measured.original.storedBytes > 8192);
  assert.ok(measured.original.rangeCount > 1);
  assert.ok(measured.original.maxRangeBytes <= 8192);
  assert.equal(measured.original.storedSha256, measured.original.reconstructedSha256);
  assert.equal(measured.authorization.permittedPreview, "available");
  assert.equal(measured.authorization.permittedRange, "available");
  assert.equal(measured.authorization.revokedPreview, "unavailable");
  assert.equal(measured.authorization.revokedRange, "unavailable");
  assert.equal(
    measured.authorization.producerOpensBeforeRetrieval,
    measured.authorization.producerOpensAfterRetrievalAndRevocation,
  );
  assert.equal(
    measured.authorization.providerCallsBeforeRetrieval,
    measured.authorization.providerCallsAfterRetrievalAndRevocation,
  );
  for (const key of ["submitToTerminal", "preview", "ranges", "revokedReads"])
    assert.match(
      measured.timingsNs[key],
      /^\d+$/u,
      `${key} must be an observed monotonic duration`,
    );
  assert.match(measured.timingsNs.submitToFirstProviderEntry, /^\d+$/u);
  assert.equal(measured.unknown.providerWait.status, "unknown");
  assert.equal(measured.unknown.processTree.status, "unknown");
  assert.equal(measured.unknown.processTree.includesDescendants, false);
  assert.equal(measured.unknown.processGroup.status, "unknown");
  assert.equal(measured.unknown.plugins.status, "unknown");
  assert.equal(measured.unknown.cache.status, "unknown");
  assert.equal(measured.unknown.billing.status, "unknown");
  assert.equal(measured.resources.scope.kind, "sample-node-process");
  assert.equal(measured.resources.scope.includesDescendants, false);
  assert.equal(measured.resources.scope.wholeProcessTree, false);
  assert.ok(measured.resources.processRssBytes > 0);
  assert.ok(measured.resources.processPeakRssKiB > 0);
}

function verifyAcquisitionCancellation(sample) {
  const measured = sample.report;
  assert.ok(measured, "acquisition-cancellation report unavailable");
  assert.deepEqual(sample.failures, []);
  assert.equal(sample.childClosed, true);
  assert.equal(sample.stderrEof, true);
  assert.equal(sample.ipcDisconnected, true);
  assert.equal(sample.cancelRequested, true);
  assert.equal(sample.exit?.code, 0);
  assert.equal(measured.status, "cancelled");
  assert.equal(measured.cancelled, true);
  assert.deepEqual(measured.failures, []);
  assert.equal(measured.cancellation.resource, "application");
  assert.deepEqual(measured.cleanup.application, { acquired: true, status: "closed" });
  assert.deepEqual(measured.cleanup.connection, { acquired: false, status: "not-acquired" });
  assert.deepEqual(measured.cleanup.journal, { acquired: false, status: "not-acquired" });
  assert.equal(measured.providerCalls.length, 0);
}

async function runWorkload(outputPath) {
  const report = {
    version: "packed-tool-output-v1",
    case: CASE,
    failures: [],
    selection: null,
    inputs: null,
    warmups: [],
    samples: [],
    cancellationCheck: null,
    plannedRuns: null,
    completedRuns: 0,
    summaryStatistics: {
      status: "not-reported",
      reason: "bounded samples do not support percentile or dispersion claims",
    },
    unknown: {
      fullProcessTree: {
        status: "unknown",
        reason: "sample process RSS excludes descendants",
        includesDescendants: false,
      },
      pluginProcesses: { status: "unknown", reason: "not instrumented" },
      cache: { status: "unknown", reason: "not observed" },
      billing: {
        status: "unknown",
        reason: "synthetic provider supplies no monetary price evidence",
      },
      modelQuality: {
        status: "unknown",
        reason: "synthetic provider checks diagnostic delivery, not real-model reasoning",
      },
    },
  };
  let root, manifest, manifestPath, expectedManifestHash, temporary, output;
  let inputCount;
  let sourceHashes;
  const launchedSamples = [];
  try {
    assert.equal(process.versions.node, "22.23.2");
    assert.ok(
      ["darwin", "linux"].includes(process.platform),
      "POSIX private local transport required",
    );
    assert.equal(
      process.execArgv.some((arg) => /--(?:import|require|loader)/u.test(arg)),
      false,
      "unreviewed Node loader options are forbidden",
    );
    assert.equal(process.env["NODE_OPTIONS"] ?? "", "", "unreviewed Node options are forbidden");
    const rootValue = process.env["SYPI_PACKED_ROOT"];
    manifestPath = process.env["SYPI_TOOL_OUTPUT_INPUTS"];
    expectedManifestHash = process.env["SYPI_TOOL_OUTPUT_INPUTS_SHA256"];
    assert.ok(rootValue && isAbsolute(rootValue), "explicit packed artifact root required");
    root = realpathSync(rootValue);
    assert.ok(manifestPath && isAbsolute(manifestPath), "pinned packed input manifest required");
    assert.match(expectedManifestHash ?? "", /^[a-f0-9]{64}$/u);
    assert.ok(outputPath && isAbsolute(outputPath), "external report path required");
    const candidateOutput = join(realpathSync(dirname(outputPath)), basename(outputPath));
    assert.equal(existsSync(candidateOutput), false, "external report path must be new");
    assert.equal(
      within(checkoutRoot, candidateOutput),
      false,
      "raw report must be outside owning checkout",
    );
    assert.equal(
      within(root, candidateOutput),
      false,
      "raw report must be outside packed artifact",
    );
    output = candidateOutput;
    assert.ok(existsSync(join(root, "dist/packages/runtime/src/service/application.js")));
    const inputBytes = readFileSync(manifestPath);
    assert.equal(hash(inputBytes), expectedManifestHash, "packed input manifest changed");
    manifest = JSON.parse(inputBytes);
    inputCount = verifyInputs(manifest, root);
    for (const path of [
      "dist/packages/runtime/src/service/application.js",
      "dist/packages/client/src/local-connection.js",
      "dist/packages/client/src/remote-profile-peer.js",
      "dist/packages/protocol/src/rpc-envelope.js",
      "dist/packages/protocol/src/session-contract.js",
      "dist/packages/runtime/src/storage/journal.js",
      "dist/packages/runtime/src/artifacts/originals.js",
    ])
      assert.ok(Object.hasOwn(manifest, join(root, path)), `packed input manifest omitted ${path}`);
    sourceHashes = {
      sample: hash(readFileSync(sampleSource)),
      test: hash(readFileSync(fileURLToPath(import.meta.url))),
    };
    const warmups = matchedCost ? 0 : selectedCount("SYPI_TOOL_OUTPUT_WARMUPS", 0, 0, 1);
    const repeats = matchedCost ? 2 : selectedCount("SYPI_TOOL_OUTPUT_REPEATS", 1, 1, 3);
    if (matchedCost) {
      assert.ok(
        process.env["SYPI_REDUCER_PACKAGE"],
        "matched task requires official reducer archive",
      );
      assert.notEqual(
        process.env["SYPI_REDUCER_RETRIEVE"],
        "1",
        "matched task must use identical tools",
      );
    }
    report.selection = {
      workload: "one synthetic 32-KiB UTF-8 managed-file read and stored-original range retrieval",
      warmups,
      repeats,
      maximumWarmups: 1,
      maximumRepeats: 3,
    };
    report.plannedRuns = warmups + repeats;
    const temporaryParent = realpathSync(tmpdir());
    assert.equal(
      within(checkoutRoot, temporaryParent),
      false,
      "temporary parent must be outside owning checkout",
    );
    assert.equal(
      within(root, temporaryParent),
      false,
      "temporary parent must be outside packed artifact",
    );
    temporary = mkdtempSync(join(temporaryParent, "sypi-tool-output-"));
    assert.equal(
      within(checkoutRoot, temporary),
      false,
      "raw workload data must be outside owning checkout",
    );
    assert.equal(
      within(root, temporary),
      false,
      "raw workload data must be outside packed artifact",
    );
    assert.equal(
      within(temporary, output),
      false,
      "aggregate report must outlive temporary cleanup",
    );
    report.inputs = {
      root,
      manifestPath,
      manifestSha256: expectedManifestHash,
      physicalFiles: inputCount,
      sourceSha256: sourceHashes,
      node: process.versions.node,
      executable: process.execPath,
      argv: process.argv,
    };
    for (let index = 0; index < report.plannedRuns; index++) {
      const phase = matchedCost
        ? index === 0
          ? "core"
          : "reducer"
        : index < warmups
          ? "warmup"
          : "sample";
      const measured = await runSample(index + 1, phase, root, temporary, launchedSamples);
      report.completedRuns++;
      if (phase === "warmup") report.warmups.push(measured);
      else report.samples.push(measured);
      verifySample(measured);
      if (!measured.childClosed || measured.failures.length) break;
    }
    assert.equal(report.warmups.length, warmups, "not all selected warmups completed");
    assert.equal(report.samples.length, repeats, "not all selected measured samples completed");
    if (matchedCost) {
      const [core, reduced] = report.samples.map((sample) => sample.report);
      assert.equal(core.reducer.enabled, false);
      assert.equal(reduced.reducer.enabled, true);
      assert.deepEqual(core.fixture, reduced.fixture, "matched task, seed and source must agree");
      assert.deepEqual(core.taskRequests, reduced.taskRequests, "fixture responses must agree");
      assert.deepEqual(core.taskCost, reduced.taskCost);
      assert.ok(reduced.providerCalls[1].requestBytes < core.providerCalls[1].requestBytes);
      report.matchedTaskCost = {
        core: core.taskCost,
        reduced: reduced.taskCost,
        continuationRequestBytes: {
          core: core.providerCalls[1].requestBytes,
          reduced: reduced.providerCalls[1].requestBytes,
        },
      };
    }
    report.cancellationCheck = await runSample(
      report.plannedRuns + 1,
      "acquisition-cancel",
      root,
      temporary,
      launchedSamples,
      "application",
    );
    verifyAcquisitionCancellation(report.cancellationCheck);
  } catch (error) {
    report.failures.push(errorText(error).slice(0, 4096));
  } finally {
    if (manifest && root) {
      try {
        inputCount = verifyInputs(manifest, root);
        assert.equal(
          hash(readFileSync(manifestPath)),
          expectedManifestHash,
          "packed manifest changed during workload",
        );
        assert.equal(
          hash(readFileSync(sampleSource)),
          sourceHashes.sample,
          "sample source changed during workload",
        );
        assert.equal(
          hash(readFileSync(fileURLToPath(import.meta.url))),
          sourceHashes.test,
          "test source changed during workload",
        );
      } catch (error) {
        report.failures.push(errorText(error).slice(0, 4096));
      }
    }
    if (temporary) {
      if (launchedSamples.every((sample) => sample.childClosed)) {
        makeFixtureWritable(temporary);
        rmSync(temporary, { recursive: true });
      } else report.retainedDirectory = temporary;
    }
    if (output)
      writeFileSync(output, JSON.stringify(report, null, 2) + "\n", {
        flag: "wx",
        mode: 0o600,
      });
  }
  assert.deepEqual(report.failures, [], "tool-output workload failed; inspect external report");
  assert.equal(report.warmups.length, report.selection.warmups);
  assert.equal(report.samples.length, report.selection.repeats);
}

await test(CASE, async () => {
  await runWorkload(process.env["SYPI_TOOL_OUTPUT_REPORT"]);
});

await test("packed tool-output workflow never writes rejected report targets", async () => {
  const rootValue = process.env["SYPI_PACKED_ROOT"];
  assert.ok(rootValue && isAbsolute(rootValue), "explicit packed artifact root required");
  const root = realpathSync(rootValue);
  for (const [directory, reason] of [
    [checkoutRoot, "raw report must be outside owning checkout"],
    [root, "raw report must be outside packed artifact"],
  ]) {
    const target = join(directory, `sypi-rejected-report-${process.pid}.json`);
    assert.equal(existsSync(target), false, "rejection control target must be new");
    try {
      await assert.rejects(runWorkload(target), (error) => {
        assert.ok(
          error.actual?.some((message) => message.startsWith(reason)),
          "wrong rejection boundary",
        );
        return true;
      });
      assert.equal(
        existsSync(target),
        false,
        "rejected report target was written during failure cleanup",
      );
    } finally {
      if (existsSync(target)) rmSync(target);
    }
  }
});
