import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
  externalDirectory,
  fixture,
  loadMeasurement,
  runSample,
} from "../../../bench/task-cost-sample.mjs";

// Defect: stale edits mutate files, or failed attempts and unknown usage disappear from task cost.
// Entry: packed production file loop and separately compiled unchanged measurement helper.
// Stimulus: known stale refusal, then a fresh scoped current-revision user admission.
// Oracle: unchanged first bytes, exact second bytes, both receipts retained, monetary total UNKNOWN.
void test(
  "packed coding attempts retain known stale refusal and approved edit costs",
  { timeout: 10000 },
  async () => {
    const packedRoot = realpathSync(process.env["SYPI_PACKED_ROOT"]);
    const artifactParent = externalDirectory(process.env["SYPI_TASK_COST_DIRECTORY"], packedRoot);
    const helper = await loadMeasurement(process.env["SYPI_TASK_COST_HELPER_MANIFEST"], packedRoot);
    let temporary;
    let report;
    const failures = [];
    try {
      temporary = mkdtempSync(join(artifactParent, "coding-attempt-"));
      const directory = join(temporary, "sample");
      mkdirSync(directory, { mode: 0o700 });
      report = await runSample({
        packedRoot,
        directory,
        summarizeTaskCosts: helper.summarizeTaskCosts,
      });
      report.helperProvenance = helper.manifest;
      assert.deepEqual(report.failures, []);
      assert.equal(report.cleanup.journalClosed, true);
      assert.equal(report.attempts.length, 2);
      assert.equal(report.attempts[0].bytesAfter, fixture.before);
      assert.equal(report.attempts[1].bytesAfter, fixture.after);
      assert.equal(readFileSync(join(directory, "workspace", fixture.path), "utf8"), fixture.after);
      assert.deepEqual(report.measurement.attempts, { total: 2, successful: 1, failed: 1 });
      assert.equal(report.measurement.totalCost.status, "unknown");
      assert.deepEqual(report.measurement.totalCost.unknownAttempts, {
        usage: 1,
        pricing: 1,
        subscription: 0,
      });
      assert.equal(report.measurement.costPerSuccessfulTask.status, "unknown");
      assert.equal(report.prohibitedToolProbe.turn.reason, "unsupported-tool");
      assert.equal(report.prohibitedToolProbe.bytesAfter, fixture.after);
      assert.equal(report.prohibitedToolProbe.usageObservations.length, 1);
      assert.equal(report.allAdmissionMeasurement.attempts.total, 3);
      assert.deepEqual(report.allAdmissionMeasurement.totalCost.unknownAttempts, {
        usage: 2,
        pricing: 1,
        subscription: 0,
      });
      for (const attempt of report.attempts) {
        assert.equal(attempt.turn.responses.length, 2);
        assert.equal(attempt.usage.length, 2);
        assert.equal(attempt.privateBytesAfter, fixture.before);
        assert.ok(attempt.usageObservations.length > 0, "usage observations were recorded");
        for (const observation of attempt.usageObservations) {
          assert.deepEqual(observation.scope, attempt.receipt.scope);
          const effect = attempt.receipt.effects.find(
            (entry) => entry.effectId === observation.effectId,
          );
          assert.ok(effect);
          assert.equal(effect.resultSequence, observation.resultSequence);
        }
        assert.ok(attempt.receipt.effects.length > 0, "receipt effects were recorded");
        assert.ok(attempt.receipt.effects.every((effect) => effect.outcome !== null));
        assert.ok(BigInt(attempt.loopNs) > 0n);
      }
      assert.equal(report.attempts[0].usage.length, 2);
      assert.ok(report.attempts[0].usage.every((usage) => usage.inputTokens === null));
      assert.equal(report.attempts[1].usage.length, 2);
      assert.ok(report.attempts[1].usage.every((usage) => usage.inputTokens === 11));
    } catch (error) {
      failures.push(error);
    } finally {
      if (temporary) {
        if (report?.cleanup.journalClosed === true) {
          try {
            rmSync(temporary, { recursive: true, force: true });
            report.cleanup.temporary = { status: "removed", path: temporary };
          } catch (error) {
            failures.push(error);
            report.cleanup.temporary = { status: "removal-failed", path: temporary };
          }
        } else {
          failures.push(
            new Error(
              "temporary retained: journal close not proven; coordinator reconciliation required",
            ),
          );
          if (report) report.cleanup.temporary = { status: "retained", path: temporary };
        }
      }
      if (report) {
        report.testFailures = failures.map((error) => error.stack ?? String(error));
        try {
          writeFileSync(
            join(artifactParent, `coding-attempt-${process.pid}.json`),
            JSON.stringify(report, null, 2),
            { flag: "wx", mode: 0o600 },
          );
        } catch (error) {
          failures.push(error);
        }
      }
    }
    if (failures.length)
      throw new AggregateError(failures, "coding attempt workload or cleanup failed");
  },
);
