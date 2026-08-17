#!/usr/bin/env node

import assert from "node:assert/strict";
import { test } from "node:test";

import { auditQuality, collectQualityInput } from "./check-quality.mjs";

const input = collectQualityInput();

void test("accepts the current attribution, package, and strict-gate inventory", () => {
  const audit = auditQuality(input);

  assert.equal(audit.pass, true);
  assert.equal(audit.findings.length, 0);
  assert.equal(audit.packageCount, 10);
  assert.equal(audit.nestedFormatterCount, 0);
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
