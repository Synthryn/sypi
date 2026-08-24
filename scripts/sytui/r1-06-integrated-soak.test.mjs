import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { parseArguments } from "./r1-06-integrated-soak-args.mjs";
import { localProvenance, runIntegratedSoakEvidence } from "./r1-06-integrated-soak.mjs";

test("parses only the bounded integrated-soak output option", () => {
  assert.deepEqual(parseArguments(["--", "--output", "/tmp/integrated-report.json"]), {
    output: "/tmp/integrated-report.json",
  });
  assert.throws(() => parseArguments(["--receipt", "/tmp/receipt.json"]), /unknown option/u);
  assert.throws(() => parseArguments(["--output"]), /requires a path/u);
  assert.equal(localProvenance().apiSurface, "packed-public-api");
  assert.equal(localProvenance().independentAttestation, "required-external");
});

test("runs packed createApp/runApp paths and refuses local trusted admission", async () => {
  const directory = mkdtempSync(join(tmpdir(), "sytui-r1-06-integrated-"));
  try {
    const output = join(directory, "report.json");
    const result = await runIntegratedSoakEvidence({ output });
    assert.equal(result.admission, "blocked");
    assert.equal(result.receipt, null);
    assert.equal(result.report.status, "passed");
    assert.equal(result.report.trusted, false);
    assert.deepEqual(result.report.missingCoverage, []);
    assert.equal(result.report.measurements.length, 4);
    assert.ok(result.report.measurements.every((measurement) => measurement.withinBudget));
    assert.ok(result.report.measurements[0].events > 0);
    assert.ok(result.report.measurements[0].writes > 0);
    assert.equal(JSON.parse(readFileSync(output, "utf8")).admission, "blocked");
  } finally {
    rmSync(directory, { force: true, recursive: true });
  }
});
