#!/usr/bin/env node

import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import {
  runLocalizationSuite,
  serializeLocalizationEvidence,
} from "../../packages/sytui-testing/src/localization.ts";

const fixturePath = new URL(
  "../../packages/sytui-testing/test/fixtures/localization-cases.json",
  import.meta.url,
);
const fixtureText = readFileSync(fixturePath, "utf8");
const fixture = JSON.parse(fixtureText);
const outputDirectory = readOutputDirectory(process.argv.slice(2));
const result = runLocalizationSuite(fixture);

if (!result.pass) throw new Error("P0-07 localization suite did not meet the 28/30 threshold");

mkdirSync(outputDirectory, { recursive: true });
writeFileSync(
  join(outputDirectory, "localization-matrix.json"),
  `${JSON.stringify(
    {
      schemaVersion: 1,
      ticket: "P0-07",
      fixtureSha256: sha256(fixtureText),
      baselineSha256: sha256(serializeLocalizationEvidence(result.baseline)),
      threshold: result.threshold,
      total: result.total,
      passed: result.passed,
      counts: result.counts,
      observations: result.observations,
    },
    null,
    2,
  )}\n`,
);
writeFileSync(join(outputDirectory, "defect-register.md"), createDefectRegister(result));
writeFileSync(join(outputDirectory, "thirty-defect-report.md"), createReport(result));

function readOutputDirectory(args) {
  const index = args.indexOf("--output");
  const output = index >= 0 ? args[index + 1] : undefined;
  if (output === undefined || output.length === 0) {
    throw new Error("usage: node scripts/sytui/localization-report.mjs --output <directory>");
  }
  return output;
}

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function createDefectRegister(run) {
  const rows = run.observations.map(
    (observation) =>
      `| ${observation.id} | ${observation.intendedLayer} | ${observation.firstFailureLayer ?? "none"} | ${observation.changedLayers.join(", ") || "none"} | ${observation.unrelatedGoldenChurn ? "yes" : "no"} | ${observation.pass ? "pass" : "fail"} |`,
  );
  return [
    "# P0-07 defect register",
    "",
    "Each row is one isolated mutation through the authored-scene, CellFrame, and memory-host transaction pipeline. `first failure` is the first changed artifact in semantic, cell/layout, encoder/session order; downstream propagation is expected, but upstream churn fails the case.",
    "",
    "| defect | intended layer | first failure | changed layers | unrelated golden churn | result |",
    "| --- | --- | --- | --- | --- | --- |",
    ...rows,
    "",
  ].join("\n");
}

function createReport(run) {
  return [
    "# P0-07 thirty-defect localization report",
    "",
    "The suite seeds 30 deliberately isolated defects: ten semantic, ten cell/layout, and ten encoder/session. A case passes when its intended artifact is the first observed change and no upstream golden churn appears. The pipeline admits an authored JSX-like tree, composes a Unicode CellFrame, and drives a deterministic memory-host transaction/session.",
    "",
    `- total cases: ${run.total}`,
    `- localized passes: ${run.passed}`,
    `- required threshold: ${run.threshold}`,
    `- semantic cases: ${run.counts.semantic}`,
    `- cell/layout cases: ${run.counts["cell-layout"]}`,
    `- encoder/session cases: ${run.counts["encoder-session"]}`,
    `- gate: ${run.pass ? "passed" : "failed"}`,
    "",
    "Evidence order:",
    "",
    "```text",
    "semantic -> cell-layout -> encoder-session -> golden-churn check",
    "```",
    "",
    "The fixture and baseline are content-addressed in `localization-matrix.json`; no wall clock, terminal, network, credential, or ambient random source participates in the run.",
    "",
  ].join("\n");
}
