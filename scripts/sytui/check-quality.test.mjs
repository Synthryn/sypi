#!/usr/bin/env node

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import {
  auditQuality,
  collectQualityInput,
  PACKAGE_GRAPH,
  PACKAGE_TEST_GRAPH,
  SYTUI_ORCHESTRATION_BUDGETS,
} from "./check-quality.mjs";
import { computeManifestDigest } from "../../packages/sytui-spec/src/manifest.ts";

const input = collectQualityInput();
const repositoryRoot = fileURLToPath(new URL("../../", import.meta.url));

function oversizedFixture(header = "") {
  return `${header}${Array.from(
    { length: 2_201 },
    (_, index) => `export const fixtureValue${index} = ${index};`,
  ).join("\n")}\n`;
}

function lintArguments(path) {
  return [
    "--config",
    "packages/sytui-oxlint.json",
    "--type-aware",
    "--tsconfig",
    "tsconfig.sytui.json",
    "--deny-warnings",
    "--no-error-on-unmatched-pattern",
    path,
  ];
}

void test("accepts the current attribution, package, and strict-gate inventory", () => {
  const audit = auditQuality(input);

  assert.equal(audit.pass, true);
  assert.equal(audit.findings.length, 0);
  assert.equal(audit.packageCount, 14);
  assert.equal(audit.packageScriptCount, 3);
  assert.deepEqual(
    input.packageFiles.map((file) => file.directory),
    [
      "sytui",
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
  assert.equal(input.rootPackage.scripts["sytui:check"], "npm run sytui:check:fast");
});

void test("rejects stale and self-consistent untrusted contract metadata", () => {
  const stale = structuredClone(input.specManifest);
  stale.manifestDigest = "f".repeat(64);
  let audit = auditQuality({ ...input, specManifest: stale });
  assert.ok(
    audit.findings.some(
      (finding) =>
        finding.rule === "SYTUI-SPEC-MANIFEST" && finding.message.includes("SYTUI_HASH_MISMATCH"),
    ),
  );

  const forged = structuredClone(input.specManifest);
  forged.artifactDigests.compatibilityMatrix = "e".repeat(64);
  forged.manifestDigest = computeManifestDigest(forged);
  audit = auditQuality({ ...input, specManifest: forged });
  assert.ok(
    audit.findings.some(
      (finding) =>
        finding.rule === "SYTUI-SPEC-MANIFEST" && finding.message.includes("SYTUI_HASH_MISMATCH"),
    ),
  );
});

void test("bounds every reachable script test lane", () => {
  for (const name of [
    "sytui:script:test",
    "sytui:script:test:rest",
    "sytui:script:test:fast",
    "sytui:script:test:fast:contracts",
    "sytui:runner:test",
  ]) {
    const command = input.rootPackage.scripts[name];
    const timeout = /--test-timeout=(\d+)/u.exec(command ?? "");
    assert.ok(timeout, `${name} timeout`);
    assert.ok(Number(timeout[1]) <= 180_000, `${name} timeout ceiling`);
  }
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

void test("rejects generated-data modules without their provenance marker", () => {
  const audit = auditQuality({
    ...input,
    laneFiles: [
      ...input.laneFiles,
      {
        path: "scripts/sytui/unmarked.generated-data.mjs",
        text: "export const values = [];\n",
      },
    ],
  });

  assert.ok(
    audit.findings.some(
      (finding) =>
        finding.rule === "SYTUI-ORCHESTRATION-INVENTORY" &&
        finding.path === "scripts/sytui/unmarked.generated-data.mjs",
    ),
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
  const facadeScripts = { ...input.rootPackage.scripts };
  facadeScripts["sytui:package:build"] = facadeScripts["sytui:package:build"].replace(
    "npm --prefix packages/sytui run build",
    "",
  );
  const facadeAudit = auditQuality({
    ...input,
    rootPackage: { ...input.rootPackage, scripts: facadeScripts },
  });
  assert.ok(
    facadeAudit.findings.some(
      (finding) =>
        finding.rule === "SYTUI-PACKAGE-AGGREGATE" &&
        finding.path === "sytui:package:build" &&
        finding.message.includes("sytui"),
    ),
  );
});

void test("keeps the runtime graph separate from exact test-only sibling edges", () => {
  assert.equal(Object.keys(PACKAGE_GRAPH).length, 14);
  assert.deepEqual(PACKAGE_GRAPH.sytui, [
    "@sytui/controllers",
    "@sytui/core",
    "@sytui/host-node",
    "@sytui/jsx",
    "@sytui/ui",
  ]);
  assert.deepEqual(PACKAGE_GRAPH["sytui-react"], ["@sytui/core", "@sytui/jsx", "@sytui/spec"]);
  assert.deepEqual(PACKAGE_GRAPH["sytui-testing"], [
    "@sytui/controllers",
    "@sytui/core",
    "@sytui/host-node",
    "@sytui/jsx",
    "@sytui/spec",
    "@sytui/ui",
  ]);
  assert.deepEqual(PACKAGE_TEST_GRAPH.sytui, []);
  assert.deepEqual(PACKAGE_TEST_GRAPH["sytui-react"], ["@sytui/vue"]);
  assert.deepEqual(PACKAGE_TEST_GRAPH["sytui-testing"], []);
});

void test("rejects a test-only sibling promoted into runtime dependencies", () => {
  const packageFile = input.packageFiles.find((file) => file.directory === "sytui");
  assert.ok(packageFile);
  const audit = auditQuality({
    ...input,
    packageFiles: input.packageFiles.map((file) =>
      file.directory === "sytui"
        ? {
            ...file,
            manifest: {
              ...file.manifest,
              dependencies: {
                ...file.manifest.dependencies,
                "@sytui/primitives": "0.0.0",
              },
            },
          }
        : file,
    ),
  });

  assert.ok(
    audit.findings.some(
      (finding) =>
        finding.rule === "SYTUI-EDGE" &&
        finding.path === packageFile.path &&
        finding.message.includes("runtime edge @sytui/primitives"),
    ),
  );
});

void test("keeps the packed-import ambient-I/O exception exact", () => {
  const packedImport = input.sourceFiles.find(
    (file) => file.path === "packages/sytui-spec/test/packed-import.test.mjs",
  );
  const packCheck = input.sourceFiles.find(
    (file) => file.path === "packages/sytui/scripts/pack-check.mjs",
  );
  assert.ok(packedImport);
  assert.ok(packCheck);
  const audit = auditQuality({
    ...input,
    sourceFiles: [
      ...input.sourceFiles,
      {
        path: "packages/sytui-spec/test/unapproved-ambient.test.mjs",
        text: "const environment = process.env;\n",
      },
    ],
  });

  assert.equal(
    audit.findings.some(
      (finding) =>
        finding.rule === "SYTUI-AMBIENT-IO" && finding.path.startsWith(`${packedImport.path}:`),
    ),
    false,
  );
  assert.equal(
    audit.findings.some(
      (finding) =>
        finding.rule === "SYTUI-AMBIENT-IO" && finding.path.startsWith(`${packCheck.path}:`),
    ),
    false,
  );
  assert.ok(
    audit.findings.some(
      (finding) =>
        finding.rule === "SYTUI-AMBIENT-IO" &&
        finding.path === "packages/sytui-spec/test/unapproved-ambient.test.mjs:1",
    ),
  );
});

void test("rejects an undeclared test-only sibling edge", () => {
  const packageFile = input.packageFiles.find((file) => file.directory === "sytui");
  assert.ok(packageFile);
  const audit = auditQuality({
    ...input,
    packageFiles: input.packageFiles.map((file) =>
      file.directory === "sytui"
        ? {
            ...file,
            manifest: {
              ...file.manifest,
              devDependencies: {
                ...file.manifest.devDependencies,
                "@sytui/primitives": "0.0.0",
              },
            },
          }
        : file,
    ),
  });

  assert.ok(
    audit.findings.some(
      (finding) =>
        finding.rule === "SYTUI-EDGE" &&
        finding.path === packageFile.path &&
        finding.message.includes("test-only edge @sytui/primitives"),
    ),
  );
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

void test("applies script size rules and limits exceptions to generated data", () => {
  const fixtureDirectory = mkdtempSync(join(repositoryRoot, "scripts", "sytui", ".lint-fixture-"));
  const scriptPath = join(fixtureDirectory, "oversized.mjs");
  const generatedPath = join(fixtureDirectory, "oversized.generated-data.mjs");
  const oxlintPath = join(repositoryRoot, "node_modules", ".bin", "oxlint");

  try {
    writeFileSync(scriptPath, oversizedFixture());
    writeFileSync(generatedPath, oversizedFixture("// @generated data\n"));

    assert.throws(
      () =>
        execFileSync(oxlintPath, lintArguments(scriptPath), {
          cwd: repositoryRoot,
          encoding: "utf8",
        }),
      (error) => /max-lines/u.test(`${error.stdout ?? ""}${error.stderr ?? ""}`),
    );
    execFileSync(oxlintPath, lintArguments(generatedPath), {
      cwd: repositoryRoot,
      encoding: "utf8",
      stdio: "pipe",
    });
  } finally {
    rmSync(fixtureDirectory, { recursive: true, force: true });
  }
});

void test("executes the independent conformance typecheck, lint, and format lanes", () => {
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
  assert.equal(manifest.peerDependencies?.sytui, "0.0.0");

  const typecheckFiles = execFileSync("npm", ["run", "sytui:typecheck", "--", "--listFilesOnly"], {
    cwd: repositoryRoot,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  assert.match(typecheckFiles, /examples[\\/]sytui-independent-conformance[\\/]src[\\/]cli\.ts/u);
  assert.match(typecheckFiles, /packages[\\/]sytui[\\/]src[\\/]index\.ts/u);

  for (const command of ["sytui:lint", "sytui:format:check"]) {
    execFileSync("npm", ["run", command], { cwd: exampleRoot, stdio: "pipe" });
  }
});
