import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  existsSync,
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
import { runSample } from "../../../bench/history-reopen-sample.mjs";

const CASE = "packed history and originals survive normal storage reopen";
const WARMUPS = 1;
const REPEATS = 2;
const sourceRoot = realpathSync(fileURLToPath(new URL("../../../", import.meta.url)));
const checkoutRoot = sourceRoot.includes(`${sep}.worktrees${sep}`)
  ? sourceRoot.split(`${sep}.worktrees${sep}`)[0]
  : sourceRoot;
const sampleSource = fileURLToPath(new URL("history-reopen-sample.mjs", import.meta.url));
const testSource = fileURLToPath(import.meta.url);
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const unknown = (reason) => ({ status: "unknown", reason });
const within = (root, path) => {
  const name = relative(root, path);
  return name === "" || (!name.startsWith(`..${sep}`) && name !== ".." && !isAbsolute(name));
};

function requiredPath(name) {
  const value = process.env[name];
  assert.ok(value && isAbsolute(value), `${name} must be an explicit absolute path`);
  return value;
}

function verifyInputs(manifest, root) {
  const entries = Object.entries(manifest);
  assert.ok(entries.length > 0, "empty packed input manifest");
  for (const [path, digest] of entries) {
    assert.ok(isAbsolute(path), "packed input path must be absolute");
    const physical = realpathSync(path);
    assert.equal(physical, path, "packed input path must be canonical");
    assert.ok(within(root, physical), "packed input outside selected root");
    assert.match(digest, /^[a-f0-9]{64}$/u);
    assert.equal(hash(readFileSync(path)), digest, `packed input changed: ${path}`);
  }
  const required = [
    "dist/packages/runtime/src/service/application.js",
    "dist/packages/client/src/local-connection.js",
    "dist/packages/protocol/src/rpc-envelope.js",
    "dist/packages/protocol/src/session-contract.js",
    "dist/packages/runtime/src/storage/journal.js",
    "dist/packages/runtime/src/storage/journal-worker.js",
    "dist/packages/runtime/src/artifacts/originals.js",
  ].map((path) => realpathSync(join(root, path)));
  for (const path of required) {
    assert.ok(manifest[path], `packed input manifest omitted ${path}`);
    assert.equal(hash(readFileSync(path)), manifest[path], `packed input changed: ${path}`);
  }
  return { entries: entries.length, required };
}

function assertSample(sample) {
  assert.deepEqual(sample.failures, []);
  assert.equal(sample.submissions, 16);
  assert.ok(sample.corpusBytes.source >= sample.corpusBytes.sourceTarget);
  assert.ok(
    sample.corpusBytes.userMessages.every((bytes) => bytes >= sample.corpusBytes.userMessageTarget),
  );
  assert.equal(sample.records.beforeClose.length, sample.submissions);
  assert.deepEqual(sample.records.afterReopen, sample.records.beforeClose);
  assert.deepEqual(
    sample.records.beforeClose.map((entry) => entry.scope.submissionId),
    Array.from({ length: sample.submissions }, (_, index) => `history-reopen-${index + 1}`),
  );
  let priorSequence = 0n;
  for (const [index, entry] of sample.records.afterReopen.entries()) {
    assert.equal(entry.canonicalSubmission, JSON.stringify(entry.submission));
    assert.equal(entry.canonicalOriginal, JSON.stringify(entry.original));
    assert.deepEqual(entry.scope, entry.submission.scope);
    assert.equal(entry.submission.effects.length, 3);
    assert.deepEqual(
      entry.effect,
      entry.submission.effects.find((effect) => effect.effectId === entry.effect.effectId),
    );
    for (const effect of entry.submission.effects) {
      assert.equal(effect.outcome, "completed");
      assert.notEqual(effect.resultSequence, null);
    }
    assert.equal(entry.effect.outcome, "completed");
    assert.notEqual(entry.effect.resultSequence, null);
    assert.equal(entry.original.operation.kind, "managed-file-read");
    assert.equal(entry.original.operation.path, "allowed/history.txt");
    assert.equal(entry.original.operation.journalSubmissionId, entry.scope.submissionId);
    assert.equal(entry.original.result.status, "completed");
    assert.equal(entry.original.result.operation, "read");
    assert.ok(Buffer.byteLength(entry.original.result.text, "utf8") >= 2048);
    const sequence = BigInt(entry.submission.admissionSequence);
    assert.ok(sequence > priorSequence, `submission ${index + 1} lost journal order`);
    priorSequence = sequence;
  }
  assert.equal(sample.provider.requestCount, sample.submissions * 2);
  assert.equal(sample.providerRequests.length, sample.provider.requestCount);
  assert.deepEqual(
    sample.providerRequests.map((request) => request.round),
    Array.from({ length: sample.submissions }, () => [1, 2]).flat(),
  );
  assert.equal(sample.providerRequestsAfterGeneration, sample.provider.requestCount);
  assert.equal(sample.providerRequestsAfterReopen, sample.providerRequestsAfterGeneration);
  assert.equal(sample.producerOpensAfterGeneration, sample.submissions);
  assert.equal(sample.producerOpensAfterReopen, sample.producerOpensAfterGeneration);
  assert.equal(sample.producerOpens, sample.producerOpensAfterReopen);
  assert.equal(sample.sourceRemovedBeforeReopen, true);
  assert.deepEqual(sample.scopeIsolation, {
    correctScopeAvailable: true,
    mismatchedScopeUnavailable: true,
  });
  assert.deepEqual(sample.cleanup, {
    connectionClosed: true,
    dispatchesDrained: true,
    applicationClosed: true,
  });
  for (const key of [
    "applicationStart",
    "clientConnect",
    "generation",
    "baselineOpen",
    "baselineRead",
    "normalClose",
    "reopen",
    "reopenedRead",
  ])
    assert.match(
      sample.timingsNs[key],
      /^\d+$/u,
      `${key} must use a monotonic nanosecond duration`,
    );
  assert.match(sample.provider.handlerElapsedNs, /^\d+$/u);
}

await test(CASE, { timeout: 100_000 }, async () => {
  const root = realpathSync(requiredPath("SYPI_PACKED_ROOT"));
  const manifestPath = realpathSync(requiredPath("SYPI_HISTORY_INPUTS"));
  const reportPath = requiredPath("SYPI_HISTORY_REPORT");
  const output = join(realpathSync(dirname(reportPath)), basename(reportPath));
  assert.equal(within(checkoutRoot, output), false, "raw report must be outside checkout");
  assert.equal(within(root, output), false, "raw report must be outside packed inputs");
  assert.equal(within(checkoutRoot, manifestPath), false, "input manifest must be external");
  assert.equal(within(root, manifestPath), false, "input manifest must be outside packed inputs");
  const temporaryRoot = realpathSync(tmpdir());
  assert.equal(
    within(checkoutRoot, temporaryRoot),
    false,
    "temporary root must be outside checkout",
  );
  assert.equal(within(root, temporaryRoot), false, "temporary root must be outside packed inputs");
  assert.equal(within(temporaryRoot, output), false, "raw report must be outside temporary state");
  assert.equal(existsSync(output), false, "refuse to overwrite an existing raw report");
  assert.equal(process.versions.node, "22.23.2");
  assert.equal(process.env["NODE_OPTIONS"] ?? "", "", "unreviewed Node options");
  assert.equal(
    process.execArgv.some((arg) => /--(?:import|require|loader)/u.test(arg)),
    false,
    "unreviewed Node loader arguments",
  );

  const manifestBytes = readFileSync(manifestPath);
  const manifestDigest = process.env["SYPI_HISTORY_INPUTS_SHA256"];
  assert.match(manifestDigest ?? "", /^[a-f0-9]{64}$/u);
  assert.equal(hash(manifestBytes), manifestDigest, "packed input manifest changed");
  const manifest = JSON.parse(manifestBytes);
  const inputSelection = verifyInputs(manifest, root);
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-history-reopen-"));
  assert.equal(within(checkoutRoot, temporary), false, "sample state must be outside checkout");
  assert.equal(within(root, temporary), false, "sample state must be outside packed inputs");
  assert.equal(
    within(temporary, output),
    false,
    "raw report must be outside disposable sample state",
  );

  const report = {
    version: "packed-history-reopen-v1",
    fixture: { seed: 377, submissions: 16, warmups: WARMUPS, repeats: REPEATS },
    inputs: {
      root,
      manifestPath,
      manifestSha256: manifestDigest,
      manifestEntries: inputSelection.entries,
      required: inputSelection.required,
      node: process.versions.node,
      executable: process.execPath,
      argv: process.argv,
      execArgv: process.execArgv,
      sourceSha256: {
        test: hash(readFileSync(testSource)),
        sample: hash(readFileSync(sampleSource)),
      },
    },
    samples: [],
    sampleCounts: { attempted: 0, completed: 0 },
    failures: [],
    summary: {
      percentiles: unknown("two measured repeats are too few for a tail estimate"),
      wholeProcess: unknown("in-process workload; no fresh-process performance measurement"),
      plugins: unknown("plugin loading is outside this storage-reopen workload"),
      cache: unknown("no cache state was observed"),
      billing: unknown("offline synthetic provider; no billing observation"),
      modelInference: unknown("fixed synthetic responses; no inference"),
    },
  };
  let failure;
  try {
    for (let index = 0; index < WARMUPS + REPEATS; index++) {
      const kind = index < WARMUPS ? "warmup" : "measured";
      const directory = join(temporary, `${kind}-${index + 1}`);
      report.sampleCounts.attempted++;
      let sample;
      try {
        sample = await runSample({ root, directory });
      } catch (error) {
        report.samples.push({
          kind,
          index: index + 1,
          ...error?.sample,
          failures: [
            ...(error?.sample?.failures ?? []),
            error instanceof Error ? error.message : String(error),
          ],
        });
        throw error;
      }
      report.samples.push({ kind, index: index + 1, ...sample });
      report.sampleCounts.completed++;
      assertSample(sample);
    }
    report.summary.measuredCount = REPEATS;
    report.summary.percentiles = unknown("two measured repeats are too few for a tail estimate");
  } catch (error) {
    failure = error;
    report.failures.push(error instanceof Error ? error.message : String(error));
  } finally {
    try {
      assert.equal(
        hash(readFileSync(manifestPath)),
        manifestDigest,
        "input manifest changed during run",
      );
      verifyInputs(manifest, root);
      assert.equal(
        hash(readFileSync(testSource)),
        report.inputs.sourceSha256.test,
        "test source changed during run",
      );
      assert.equal(
        hash(readFileSync(sampleSource)),
        report.inputs.sourceSha256.sample,
        "sample source changed during run",
      );
    } catch (error) {
      report.failures.push(error instanceof Error ? error.message : String(error));
      failure ??= error;
    }
    try {
      rmSync(temporary, { recursive: true });
    } catch (error) {
      report.retainedDirectory = temporary;
      report.failures.push(
        `sample cleanup: ${error instanceof Error ? error.message : String(error)}`,
      );
      failure ??= error;
    }
    writeFileSync(output, `${JSON.stringify(report, null, 2)}\n`, { flag: "wx", mode: 0o600 });
  }
  if (failure) throw failure;
  assert.equal(report.failures.length, 0);
  assert.equal(report.samples.filter((sample) => sample.kind === "measured").length, REPEATS);
});
