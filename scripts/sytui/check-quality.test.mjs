#!/usr/bin/env node

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import {
  auditQuality,
  collectQualityInput,
  SYTUI_ORCHESTRATION_BUDGETS,
} from "./check-quality.mjs";

const input = collectQualityInput();

void test("accepts the current attribution, package, and strict-gate inventory", () => {
  const audit = auditQuality(input);

  assert.equal(audit.pass, true);
  assert.equal(audit.findings.length, 0);
  assert.equal(audit.packageCount, 13);
  assert.equal(audit.packageScriptCount, 2);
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
  assert.equal(audit.orchestrationCount, Object.keys(SYTUI_ORCHESTRATION_BUDGETS).length);
});

void test("rejects orchestration growth past the checked baseline", () => {
  const target = input.laneFiles.find((file) => file.path === "scripts/sytui/ticket-runner.mjs");
  assert.ok(target);
  const audit = auditQuality({
    ...input,
    laneFiles: input.laneFiles.map((file) =>
      file.path === target.path ? { ...file, text: `${file.text}\n` } : file,
    ),
  });

  const finding = audit.findings.find(
    (candidate) =>
      candidate.rule === "SYTUI-ORCHESTRATION-BUDGET" && candidate.path === target.path,
  );
  assert.ok(finding);
  assert.match(finding.message, /checked baseline exceeded/u);
  assert.match(finding.remedy, /split/u);
});

void test("keeps the native benchmark gate on its explicit baseline", () => {
  const target = input.laneFiles.find((file) => file.path === "benchmarks/sytui/native-gate.mjs");
  assert.ok(target);
  const audit = auditQuality({
    ...input,
    laneFiles: input.laneFiles.map((file) =>
      file.path === target.path ? { ...file, text: `${file.text}\n` } : file,
    ),
  });

  assert.ok(
    audit.findings.some(
      (finding) =>
        finding.rule === "SYTUI-ORCHESTRATION-BUDGET" &&
        finding.path === target.path &&
        finding.remedy.includes("split"),
    ),
  );
});

void test("requires new handwritten orchestration modules to enter the baseline", () => {
  const audit = auditQuality({
    ...input,
    laneFiles: [
      ...input.laneFiles,
      {
        path: "scripts/sytui/new-orchestration.mjs",
        text: "#!/usr/bin/env node\nexport function run() { return 1; }\n",
      },
    ],
  });

  assert.ok(
    audit.findings.some(
      (finding) =>
        finding.rule === "SYTUI-ORCHESTRATION-INVENTORY" &&
        finding.path === "scripts/sytui/new-orchestration.mjs",
    ),
  );
});

void test("allows only explicitly marked generated-data modules outside the baseline", () => {
  const audit = auditQuality({
    ...input,
    laneFiles: [
      ...input.laneFiles,
      {
        path: "scripts/sytui/fixture.generated-data.mjs",
        text: "// @generated data\n" + "const values = [\n".repeat(2_000),
      },
    ],
  });

  assert.equal(
    audit.findings.some((finding) => finding.path === "scripts/sytui/fixture.generated-data.mjs"),
    false,
  );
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

void test("rejects aggregate package lanes that omit a closed package", () => {
  const omissions = [
    ["sytui:package:build", "npm --prefix packages/sytui-vue run build"],
    ["sytui:package:test", "sytui:package:test:vue"],
    ["sytui:lint:packages", "sytui:package:lint:vue"],
    ["sytui:format:packages", "sytui:package:format:vue"],
    ["sytui:format:packages:check", "sytui:package:format:check:vue"],
  ];
  for (const [name, token] of omissions) {
    const scripts = { ...input.rootPackage.scripts };
    scripts[name] = scripts[name].replace(token, "");
    const audit = auditQuality({
      ...input,
      rootPackage: { ...input.rootPackage, scripts },
    });
    assert.ok(
      audit.findings.some(
        (finding) =>
          finding.rule === "SYTUI-PACKAGE-AGGREGATE" &&
          finding.path === name &&
          finding.message.includes("sytui-vue"),
      ),
      name,
    );
  }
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
    "sytui:lint:scripts:tests",
    "sytui:lint:benchmarks",
    "sytui:lint:examples",
  ]) {
    assert.match(scripts[name], /--config packages\/sytui-oxlint\.json/u, name);
    assert.match(scripts[name], /--type-aware/u, name);
    assert.match(scripts[name], /--tsconfig tsconfig\.sytui\.json/u, name);
  }
  assert.match(scripts["sytui:lint:scripts"], /--ignore-pattern '\*\*\/\*\.test\.mjs'/u);
  assert.match(scripts["sytui:lint:scripts:tests"], /scripts\/sytui\/\*\.test\.mjs/u);
  assert.doesNotMatch(
    scripts["sytui:lint:scripts:tests"],
    /--allow vitest\/no-conditional-in-test/u,
  );
  const lintConfig = input.lintConfigs.find((file) => file.path === "packages/sytui-oxlint.json");
  assert.ok(lintConfig);
  assert.match(
    lintConfig.text,
    /"files":\s*\[\s*"\*\*\/scripts\/sytui\/\*\*\/\*\.test\.mjs"\s*\],\s*"rules":\s*\{\s*"vitest\/no-conditional-in-test":\s*"off"\s*\}/u,
  );
});

void test("executes the independent conformance typecheck, lint, and format lanes", () => {
  const repositoryRoot = fileURLToPath(new URL("../../", import.meta.url));
  const exampleRoot = fileURLToPath(
    new URL("../../examples/sytui-independent-conformance/", import.meta.url),
  );
  const manifest = JSON.parse(readFileSync(`${exampleRoot}/package.json`, "utf8"));
  assert.match(manifest.scripts["sytui:lint"], /--type-aware/u);
  assert.match(manifest.scripts["sytui:lint"], /--deny-warnings/u);
  assert.match(manifest.scripts["sytui:lint"], /src test/u);
  assert.match(manifest.scripts["sytui:format:check"], /--check src test/u);
  assert.match(input.rootPackage.scripts["sytui:example:check"], /sytui-independent-conformance/u);
  assert.match(input.rootPackage.scripts["sytui:lint:examples"], /sytui-independent-conformance/u);
  assert.match(
    input.rootPackage.scripts["sytui:format:examples:check"],
    /sytui-independent-conformance/u,
  );

  const typecheckFiles = execFileSync("npm", ["run", "sytui:typecheck", "--", "--listFilesOnly"], {
    cwd: repositoryRoot,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  assert.match(typecheckFiles, /examples[\\/]sytui-independent-conformance[\\/]src[\\/]cli\.ts/u);

  for (const command of ["sytui:lint", "sytui:format:check"]) {
    execFileSync("npm", ["run", command], { cwd: exampleRoot, stdio: "pipe" });
  }
});
