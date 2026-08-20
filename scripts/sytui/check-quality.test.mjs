#!/usr/bin/env node

import assert from "node:assert/strict";
import { test } from "node:test";

import { auditQuality, collectQualityInput } from "./check-quality.mjs";

const input = collectQualityInput();

void test("accepts the current attribution, package, and strict-gate inventory", () => {
  const audit = auditQuality(input);

  assert.equal(audit.pass, true);
  assert.equal(audit.findings.length, 0);
  assert.equal(audit.packageCount, 13);
  assert.deepEqual(
    input.packageFiles.map((file) => file.directory),
    [
      "sytui-controllers",
      "sytui-core",
      "sytui-extension-host",
      "sytui-extension-sdk",
      "sytui-host-node",
      "sytui-jsx",
      "sytui-primitives",
      "sytui-react",
      "sytui-solid",
      "sytui-spec",
      "sytui-testing",
      "sytui-ui",
      "sytui-vue",
    ],
  );
  assert.equal(audit.nestedFormatterCount, 0);
  assert.ok(audit.laneFileCount > 0);
});

void test("rejects a missing inherited attribution marker", () => {
  const audit = auditQuality({
    ...input,
    rootLicenseText: input.rootLicenseText.replace("Mario Zechner", "upstream author"),
  });

  assert.ok(audit.findings.some((finding) => finding.rule === "SYTUI-LICENSE"));
});

void test("rejects a nested formatter and a SyPi import fixture", () => {
  const audit = auditQuality({
    ...input,
    formatterConfigs: ["packages/sytui-core/.oxfmtrc.json"],
    sourceFiles: [
      ...input.sourceFiles,
      {
        path: "packages/sytui-core/src/forbidden.ts",
        text: 'import value from "@synthryn/sypi";\n',
      },
    ],
  });

  assert.ok(audit.findings.some((finding) => finding.rule === "SYTUI-FORMATTER-SPLIT"));
  assert.ok(audit.findings.some((finding) => finding.rule === "SYTUI-SYPI-IMPORT"));
});

void test("rejects a package outside the closed inventory", () => {
  const audit = auditQuality({
    ...input,
    packageFiles: [
      ...input.packageFiles,
      {
        directory: "sytui-rogue",
        path: "packages/sytui-rogue/package.json",
        manifest: {},
        text: "{}\n",
      },
    ],
  });

  assert.ok(audit.findings.some((finding) => finding.rule === "SYTUI-PACKAGE-INVENTORY"));
});

void test("applies source policy to non-package code lanes", () => {
  const audit = auditQuality({
    ...input,
    laneFiles: [
      ...input.laneFiles,
      {
        path: "scripts/sytui/forbidden-lane.mjs",
        text: "// eslint-disable-next-line no-console\n",
      },
    ],
  });

  assert.ok(
    audit.findings.some(
      (finding) =>
        finding.rule === "SYTUI-SUPPRESSION" &&
        finding.path === "scripts/sytui/forbidden-lane.mjs:1",
    ),
  );
});

void test("requires each non-package lint lane to load the SyTUI policy", () => {
  const scripts = input.rootPackage.scripts;
  for (const name of [
    "sytui:lint:scripts",
    "sytui:lint:benchmarks",
    "sytui:lint:examples",
    "sytui:lint:tests",
  ]) {
    assert.match(scripts[name], /--config packages\/sytui-oxlint\.json/u, name);
  }
});
