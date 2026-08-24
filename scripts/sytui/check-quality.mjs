#!/usr/bin/env node

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { basename, join, relative, resolve } from "node:path";
import {
  AMBIENT_IO_BOUNDARY_FILES,
  CODE_EXTENSIONS,
  GENERATED_DATA_HEADER,
  GENERATED_DATA_PATH,
  NESTED_LINT_CONFIG,
  POLICY_FILES,
  QUALITY_LANES,
  ROOT_EXCLUSIONS,
} from "./check-quality-policy.mjs";
import { P4_04_ORCHESTRATION_BUDGETS } from "./check-quality-p4-04-budgets.mjs";
import { verifyManifest } from "../../packages/sytui-spec/src/manifest.ts";
const ROOT = resolve(import.meta.dirname, "../..");
const splitBudget = (maxLines, maxComplexity) =>
  Object.freeze({ maxLines, maxComplexity, nextSplit: "split" });
const PACKAGE_GRAPHS = JSON.parse(
  readFileSync(join(import.meta.dirname, "check-quality-graph.json"), "utf8"),
);
export const PACKAGE_GRAPH = Object.freeze(PACKAGE_GRAPHS.runtime);
export const PACKAGE_TEST_GRAPH = Object.freeze(PACKAGE_GRAPHS.test);
// Existing orchestration files are grandfathered at their checked-in size. A
// future split may lower a limit, but adding behavior must not raise one.
export const SYTUI_ORCHESTRATION_BUDGETS = Object.freeze({
  "scripts/sytui/release-lab-accessibility-probe.mjs": splitBudget(46, 7),
  "scripts/sytui/release-lab-route-support.mjs": splitBudget(33, 1),
  "scripts/sytui/build-packages.mjs": Object.freeze({
    maxLines: 66,
    maxComplexity: 19,
    nextSplit: "package discovery and build execution",
  }),
  "scripts/sytui/check-boundaries.mjs": Object.freeze({
    maxLines: 294,
    maxComplexity: 52,
    nextSplit: "package graph loading from manifest validation",
  }),
  "scripts/sytui/check-boundaries-graph.mjs": Object.freeze({
    maxLines: 20,
    maxComplexity: 5,
    nextSplit: "split graph loading from graph composition",
  }),
  "scripts/sytui/check-boundary-syntax.mjs": Object.freeze({
    maxLines: 41,
    maxComplexity: 13,
    nextSplit: "syntax inspection from boundary policy",
  }),
  "scripts/sytui/check-errors.mjs": Object.freeze({
    maxLines: 49,
    maxComplexity: 16,
    nextSplit: "error classification from report formatting",
  }),
  "scripts/sytui/check-quality.mjs": Object.freeze({
    maxLines: 1100,
    maxComplexity: 86,
    nextSplit: "inventory collection from policy checks and report writers",
  }),
  "scripts/sytui/check-quality-p4-04-budgets.mjs": Object.freeze({
    maxLines: 27,
    maxComplexity: 2,
    nextSplit: "release budget tables from the quality inventory",
  }),
  "scripts/sytui/check-quality-policy.mjs": Object.freeze({
    maxLines: 70,
    maxComplexity: 2,
    nextSplit: "split policy constants from source inventory",
  }),
  "scripts/sytui/check-security.mjs": Object.freeze({
    maxLines: 622,
    maxComplexity: 97,
    nextSplit: "package admission from report generation",
  }),
  "scripts/sytui/fast-gate.mjs": Object.freeze({
    maxLines: 442,
    maxComplexity: 57,
    nextSplit: "stage scheduling from process supervision",
  }),
  "scripts/sytui/fast-gate-process.mjs": Object.freeze({
    maxLines: 268,
    maxComplexity: 46,
    nextSplit: "split",
  }),
  "scripts/sytui/localization-report.mjs": Object.freeze({
    maxLines: 98,
    maxComplexity: 10,
    nextSplit: "catalog loading from report rendering",
  }),
  "scripts/sytui/pack-smoke.mjs": Object.freeze({
    maxLines: 420,
    maxComplexity: 46,
    nextSplit: "package packing from temporary consumer verification",
  }),
  "scripts/sytui/pack-registry.mjs": Object.freeze({
    maxLines: 276,
    maxComplexity: 42,
    nextSplit: "registry transport from package graph verification",
  }),
  "scripts/sytui/pack-smoke-support.mjs": Object.freeze({
    maxLines: 348,
    maxComplexity: 85,
    nextSplit: "package inventory from peer-tree copying and packed metadata validation",
  }),
  "scripts/sytui/p1-08-focused.mjs": Object.freeze({
    maxLines: 22,
    maxComplexity: 5,
    nextSplit: "command setup from result verification",
  }),
  "scripts/sytui/p1-09-focused.mjs": Object.freeze({
    maxLines: 22,
    maxComplexity: 5,
    nextSplit: "command setup from result verification",
  }),
  "scripts/sytui/p1-10-focused.mjs": Object.freeze({
    maxLines: 23,
    maxComplexity: 5,
    nextSplit: "command setup from result verification",
  }),
  "scripts/sytui/p3-07-focused.mjs": Object.freeze({
    maxLines: 22,
    maxComplexity: 5,
    nextSplit: "command setup from result verification",
  }),
  "scripts/sytui/p4-01-focused.mjs": Object.freeze({
    maxLines: 68,
    maxComplexity: 15,
    nextSplit: "fixture setup from focused assertion",
  }),
  "scripts/sytui/p4-02-artifacts.mjs": Object.freeze({
    maxLines: 60,
    maxComplexity: 15,
    nextSplit: "artifact loading from receipt validation",
  }),
  "scripts/sytui/p4-02-focused.mjs": Object.freeze({
    maxLines: 189,
    maxComplexity: 61,
    nextSplit: "process execution from artifact validation",
  }),
  "scripts/sytui/p4-03-focused.mjs": Object.freeze({
    maxLines: 48,
    maxComplexity: 15,
    nextSplit: "command setup from result verification",
  }),
  "scripts/sytui/p4-04-artifacts.mjs": Object.freeze({
    maxLines: 724,
    maxComplexity: 99,
    nextSplit: "benchmark corpus evaluation from artifact writing",
  }),
  ...P4_04_ORCHESTRATION_BUDGETS,
  "scripts/sytui/p4-05-artifacts.mjs": Object.freeze({
    maxLines: 1184,
    maxComplexity: 258,
    nextSplit: "evidence admission from equivalence and report writing",
  }),
  "scripts/sytui/p4-05-focused.mjs": Object.freeze({
    maxLines: 76,
    maxComplexity: 24,
    nextSplit: "binding setup from focused verification",
  }),
  "scripts/sytui/p5-03-focused.mjs": Object.freeze({
    maxLines: 629,
    maxComplexity: 133,
    nextSplit: "candidate loading from contract evaluation",
  }),
  "scripts/sytui/release-lab-executor.mjs": Object.freeze({
    maxLines: 1992,
    maxComplexity: 371,
    nextSplit: "case validation from route admission and execution",
  }),
  "scripts/sytui/release-lab-report.mjs": Object.freeze({
    maxLines: 140,
    maxComplexity: 30,
    nextSplit: "split release matrix rendering from report assembly",
  }),
  "scripts/sytui/release-evidence-admission.mjs": splitBudget(225, 38),
  "scripts/sytui/release-evidence-admission-shared.mjs": splitBudget(165, 30),
  "scripts/sytui/release-evidence-gate-support.mjs": splitBudget(150, 40),
  "scripts/sytui/release-evidence-gate.mjs": splitBudget(407, 105),
  "scripts/sytui/security-fuzz-case.mjs": Object.freeze({
    maxLines: 1028,
    maxComplexity: 247,
    nextSplit: "supervisor execution from generated-case validation",
  }),
  "scripts/sytui/security-release-case.mjs": Object.freeze({
    maxLines: 61,
    maxComplexity: 14,
    nextSplit: "security input loading from result verification",
  }),
  "scripts/sytui/ticket-runner.mjs": Object.freeze({
    maxLines: 3371,
    maxComplexity: 712,
    nextSplit: "filesystem admission from schema validation and ticket commands",
  }),
});
export function collectQualityInput(root = ROOT) {
  const rootPackage = readJson(join(root, "package.json"));
  const packagesRoot = join(root, "packages");
  const packageDirectories = existsSync(packagesRoot)
    ? readdirSync(packagesRoot, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && /^sytui(-|$)/u.test(entry.name))
        .map((entry) => entry.name)
        .toSorted()
    : [];
  const packageFiles = packageDirectories.map((directory) => {
    const manifestPath = join(root, "packages", directory, "package.json");
    return Object.freeze({
      directory,
      path: relative(root, manifestPath),
      manifest: readJson(manifestPath),
      text: readText(manifestPath),
    });
  });
  const sourceFiles = packageDirectories
    .flatMap((directory) => walk(join(root, "packages", directory)))
    .filter((file) => CODE_EXTENSIONS.test(file))
    .map((file) => Object.freeze({ path: relative(root, file), text: readText(file) }));
  const packageScriptFiles = packageDirectories
    .flatMap((directory) => walk(join(root, "packages", directory, "scripts")))
    .filter((file) => CODE_EXTENSIONS.test(file))
    .map((file) => relative(root, file));
  const laneFiles = QUALITY_LANES.flatMap(([, path]) =>
    walk(join(root, path)).map((file) =>
      Object.freeze({ path: relative(root, file), text: readText(file) }),
    ),
  );
  const lintConfigs = [
    NESTED_LINT_CONFIG,
    ...Object.keys(PACKAGE_GRAPH).map((directory) => `packages/${directory}/.oxlintrc.json`),
  ].map((path) =>
    Object.freeze({ path, value: readJson(join(root, path)), text: readText(join(root, path)) }),
  );
  const formatterConfigs = walk(join(root, "packages"))
    .filter(
      (file) =>
        basename(file) === ".oxfmtrc.json" && relative(root, file).startsWith("packages/sytui"),
    )
    .map((file) => relative(root, file));
  const policyFiles = POLICY_FILES.map((path) =>
    Object.freeze({
      path,
      exists: existsSync(join(root, path)),
      value: readOptionalJson(join(root, path)),
    }),
  );
  return Object.freeze({
    rootPackage,
    rootPackageText: readText(join(root, "package.json")),
    rootLicenseText: readText(join(root, "LICENSE")),
    rootNoticesText: readText(join(root, "THIRD-PARTY-NOTICES")),
    rootFormatterText: readText(join(root, ".oxfmtrc.json")),
    packageFiles: Object.freeze(packageFiles),
    packageScriptFiles: Object.freeze(packageScriptFiles),
    sourceFiles: Object.freeze(sourceFiles),
    laneFiles: Object.freeze(laneFiles),
    packageDirectories: Object.freeze(packageDirectories),
    lintConfigs: Object.freeze(lintConfigs),
    formatterConfigs: Object.freeze(formatterConfigs),
    policyFiles: Object.freeze(policyFiles),
    specManifest: readOptionalJson(join(root, "spec/sytui/manifest.json")),
  });
}
export function auditQuality(input) {
  const findings = [];
  const add = (rule, path, message, remedy) => {
    findings.push(Object.freeze({ rule, path, message, remedy }));
  };
  const rootCheck = stringField(objectField(input.rootPackage, "scripts"), "check");
  if (rootCheck.includes("sytui:") || /packages\/sytui/u.test(rootCheck)) {
    add(
      "SYTUI-ROOT-GRAPH",
      "package.json",
      "the SyPi check graph reaches SyTUI",
      "keep SyTUI behind sytui:* scripts",
    );
  }
  checkRootSeparation(objectField(input.rootPackage, "scripts"), add);
  checkAttribution(input, add);
  checkLaneInventory(input, add);
  checkPackages(input.packageFiles, input.packageScriptFiles, add);
  checkNestedPolicy(input, add);
  checkSourcePolicy(input.sourceFiles, add);
  checkLaneSourcePolicy(input.laneFiles, add);
  checkOrchestrationBudgets(input.laneFiles, add);
  checkPolicyFiles(input.policyFiles, add);
  checkSpecManifest(input.specManifest, add);
  const sortedFindings = findings.toSorted((left, right) =>
    `${left.path}:${left.rule}`.localeCompare(`${right.path}:${right.rule}`),
  );
  return Object.freeze({
    pass: sortedFindings.length === 0,
    findings: Object.freeze(sortedFindings),
    packageCount: input.packageFiles.length,
    sourceCount: input.sourceFiles.length,
    packageScriptCount: input.packageScriptFiles.length,
    laneFileCount: input.laneFiles.length,
    orchestrationCount: Object.keys(SYTUI_ORCHESTRATION_BUDGETS).length,
    nestedLintCount: input.lintConfigs.length,
    nestedFormatterCount: input.formatterConfigs.length,
    policyFileCount: input.policyFiles.filter((file) => file.exists).length,
  });
}

export function writeQualityReports(input, audit, reportDirectory) {
  mkdirSync(reportDirectory, { recursive: true });
  const attribution = {
    schemaVersion: 1,
    pass: audit.pass,
    spdxExpression: "MIT",
    license: {
      path: "LICENSE",
      sha256: sha256(input.rootLicenseText),
      requiredMarkers: ["Upstream", "Mario Zechner", "Synthryn", "sypi's own additions"],
    },
    notices: {
      path: "THIRD-PARTY-NOTICES",
      sha256: sha256(input.rootNoticesText),
      requiredMarkers: ["Third-party notices for sypi", "Mario Zechner"],
    },
    packageCount: audit.packageCount,
    findings: audit.findings,
  };
  writeFileSync(
    join(reportDirectory, "attribution-report.json"),
    `${JSON.stringify(attribution, null, 2)}\n`,
  );
  writeFileSync(
    join(reportDirectory, "strict-gate-report.json"),
    `${JSON.stringify(
      {
        schemaVersion: 1,
        pass: audit.pass,
        rootExclusions: ROOT_EXCLUSIONS,
        nestedLintConfig: NESTED_LINT_CONFIG,
        nestedLintCount: audit.nestedLintCount,
        nestedFormatterCount: audit.nestedFormatterCount,
        laneFileCount: audit.laneFileCount,
        packageScriptCount: audit.packageScriptCount,
        policyFileCount: audit.policyFileCount,
        findings: audit.findings,
      },
      null,
      2,
    )}\n`,
  );
  writeFileSync(join(reportDirectory, "package-check-report.md"), packageReport(input, audit));
  writeFileSync(join(reportDirectory, "offline-install-report.md"), offlineReport(input, audit));
  writeFileSync(join(reportDirectory, "suppression-audit.md"), suppressionReport(input, audit));
}

function checkRootSeparation(scripts, add) {
  const lint = stringField(scripts, "lint");
  const format = stringField(scripts, "format");
  const formatCheck = stringField(scripts, "format:check");
  for (const exclusion of ROOT_EXCLUSIONS) {
    if (!lint.includes(`--ignore-pattern '${exclusion}'`)) {
      add(
        "SYTUI-ROOT-LINT",
        "package.json",
        `root lint is missing ${exclusion}`,
        "keep SyTUI out of the root lint input",
      );
    }
    if (!format.includes(`!${exclusion}`) || !formatCheck.includes(`!${exclusion}`)) {
      add(
        "SYTUI-ROOT-FORMAT",
        "package.json",
        `root formatter is missing ${exclusion}`,
        "keep the root formatter separate from SyTUI",
      );
    }
  }
  const syTuiLint = stringField(scripts, "sytui:lint");
  for (const stage of [
    "sytui:lint:packages",
    "sytui:lint:scripts",
    "sytui:lint:scripts:tests",
    "sytui:lint:benchmarks",
    "sytui:lint:examples",
  ]) {
    if (!syTuiLint.includes(`npm run ${stage}`))
      add(
        "SYTUI-NESTED-LINT",
        "package.json",
        `the SyTUI lint command does not execute ${stage}`,
        "run each package and non-package lint lane explicitly",
      );
  }
  const syTuiFormat = stringField(scripts, "sytui:format");
  const syTuiFormatCheck = stringField(scripts, "sytui:format:check");
  for (const stage of [
    "sytui:format:packages",
    "sytui:format:scripts",
    "sytui:format:benchmarks",
    "sytui:format:examples",
    "sytui:format:spec",
    "sytui:format:workflow",
    "sytui:format:config",
  ]) {
    if (!syTuiFormat.includes(`npm run ${stage}`))
      add(
        "SYTUI-NESTED-FORMAT",
        "package.json",
        `the SyTUI formatter does not execute ${stage}`,
        "run each formatter lane explicitly",
      );
    if (!syTuiFormatCheck.includes(`npm run ${stage}:check`))
      add(
        "SYTUI-NESTED-FORMAT",
        "package.json",
        `the SyTUI format check does not execute ${stage}:check`,
        "run each formatter check lane explicitly",
      );
  }
  for (const directory of Object.keys(PACKAGE_GRAPH)) {
    for (const kind of ["lint", "format", "format:check"]) {
      const scriptName = `sytui:package:${kind}:${directory.replace(/^sytui-/u, "")}`;
      if (
        !stringField(scripts, scriptName).includes(`npm --prefix packages/${directory} run ${kind}`)
      )
        add(
          "SYTUI-PACKAGE-LANE",
          "package.json",
          `missing explicit ${kind} lane for ${directory}`,
          "invoke each package-local command from the standalone gate",
        );
    }
  }
  checkPackageAggregateCoverage(scripts, add);
  for (const name of ["sytui:quality", "sytui:quality:test", "sytui:boundaries", "sytui:errors"]) {
    if (stringField(scripts, name).length === 0) {
      add(
        "SYTUI-QUALITY-SCRIPT",
        "package.json",
        `missing ${name}`,
        "keep the quality proof in the SyTUI namespace",
      );
    }
  }
}

function checkPackageAggregateCoverage(scripts, add) {
  const packageAggregates = [
    {
      name: "sytui:package:build",
      token: (directory) => `npm --prefix packages/${directory} run build`,
    },
    {
      name: "sytui:package:test",
      token: (directory) => `sytui:package:test:${directory.replace(/^sytui-/u, "")}`,
    },
    {
      name: "sytui:lint:packages",
      token: (directory) => `sytui:package:lint:${directory.replace(/^sytui-/u, "")}`,
    },
    {
      name: "sytui:format:packages",
      token: (directory) => `sytui:package:format:${directory.replace(/^sytui-/u, "")}`,
    },
    {
      name: "sytui:format:packages:check",
      token: (directory) => `sytui:package:format:check:${directory.replace(/^sytui-/u, "")}`,
    },
  ];
  for (const { name, token } of packageAggregates) {
    const command = stringField(scripts, name);
    for (const directory of Object.keys(PACKAGE_GRAPH)) {
      const expected = token(directory);
      if (!command.includes(expected)) {
        add(
          "SYTUI-PACKAGE-AGGREGATE",
          name,
          `aggregate package lane omits ${directory}`,
          `include ${expected} in ${name}`,
        );
      }
    }
  }
}

function checkLaneInventory(input, add) {
  for (const [name, path] of QUALITY_LANES) {
    if (!input.laneFiles.some((file) => file.path === path || file.path.startsWith(`${path}/`)))
      add(
        "SYTUI-LANE-INVENTORY",
        path,
        `required ${name} lane has no tracked files`,
        "restore the lane before relying on its formatter or quality proof",
      );
  }
}

function checkAttribution(input, add) {
  for (const marker of ["Upstream", "Mario Zechner", "Synthryn", "sypi's own additions"]) {
    if (!input.rootLicenseText.includes(marker)) {
      add(
        "SYTUI-LICENSE",
        "LICENSE",
        `missing attribution marker ${marker}`,
        "preserve the separate MIT attribution sections",
      );
    }
  }
  for (const marker of ["Third-party notices for sypi", "Mario Zechner"]) {
    if (!input.rootNoticesText.includes(marker)) {
      add(
        "SYTUI-NOTICE",
        "THIRD-PARTY-NOTICES",
        `missing notice marker ${marker}`,
        "preserve inherited third-party notices",
      );
    }
  }
}

function checkPackages(packageFiles, packageScriptFiles, add) {
  const knownPackages = new Set(Object.keys(PACKAGE_GRAPH));
  const discoveredPackages = new Set(packageFiles.map((file) => file.directory));
  for (const packageFile of packageFiles) {
    if (!knownPackages.has(packageFile.directory))
      add(
        "SYTUI-PACKAGE-INVENTORY",
        packageFile.path,
        "SyTUI package is not present in the closed package graph",
        "add the package and its dependency edges to the quality inventory",
      );
  }
  for (const directory of knownPackages) {
    if (!discoveredPackages.has(directory))
      add(
        "SYTUI-PACKAGE-INVENTORY",
        `packages/${directory}/package.json`,
        "closed SyTUI package is missing from the workspace",
        "restore the package before running the standalone gate",
      );
  }
  for (const [directory, allowedDependencies] of Object.entries(PACKAGE_GRAPH)) {
    const allowedTestDependencies = PACKAGE_TEST_GRAPH[directory] ?? [];
    const packageFile = packageFiles.find((candidate) => candidate.directory === directory);
    if (packageFile === undefined || !isRecord(packageFile.manifest)) {
      add(
        "SYTUI-PACKAGE",
        `packages/${directory}/package.json`,
        "package manifest is missing or invalid",
        "restore a closed package manifest",
      );
      continue;
    }
    const manifest = packageFile.manifest;
    const expectedName = directory.replace(/^sytui-(.+)$/u, "@sytui/$1");
    if (manifest.name !== expectedName)
      add(
        "SYTUI-PACKAGE-NAME",
        packageFile.path,
        "package name does not match its directory",
        "use the canonical @sytui name",
      );
    if (manifest.version !== "0.0.0")
      add(
        "SYTUI-PACKAGE-VERSION",
        packageFile.path,
        "incubator packages must remain 0.0.0",
        "keep the lockstep incubator version",
      );
    if (manifest.private !== true)
      add(
        "SYTUI-PACKAGE-PRIVATE",
        packageFile.path,
        "incubator package is not private",
        "keep extraction packages private until release proof",
      );
    if (manifest.license !== "MIT")
      add(
        "SYTUI-PACKAGE-LICENSE",
        packageFile.path,
        "package does not declare MIT",
        "declare the SyTUI-owned MIT expression",
      );
    if (
      !isRecord(manifest.exports) ||
      !isRecord(manifest.exports["."]) ||
      manifest.exports["./package.json"] !== "./package.json"
    ) {
      add(
        "SYTUI-PACKAGE-EXPORT",
        packageFile.path,
        "public and metadata exports are incomplete",
        "declare explicit package exports",
      );
    }
    const runtimeDependencies = objectField(manifest, "dependencies");
    const devDependencies = objectField(manifest, "devDependencies");
    const peerDependencies = objectField(manifest, "peerDependencies");
    for (const dependency of Object.keys(runtimeDependencies)) {
      if (!dependency.startsWith("@sytui/"))
        add(
          "SYTUI-OFFLINE-DEPENDENCY",
          packageFile.path,
          `external dependency ${dependency} blocks the native-free offline core`,
          "use an inward SyTUI package or defer the dependency",
        );
    }
    checkInternalEdges(runtimeDependencies, allowedDependencies, "runtime", packageFile.path, add);
    checkInternalEdges(peerDependencies, allowedDependencies, "runtime", packageFile.path, add);
    checkInternalEdges(
      devDependencies,
      allowedTestDependencies,
      "test-only",
      packageFile.path,
      add,
    );
    const packageScripts = objectField(manifest, "scripts");
    const packageRoots = ["src", "test"];
    if (packageScriptFiles.some((path) => path.startsWith(`packages/${directory}/scripts/`)))
      packageRoots.push("scripts");
    const packageTarget = packageRoots.join(" ");
    for (const [name, expected] of [
      ["lint", `oxlint --type-aware --deny-warnings ${packageTarget}`],
      ["format", `oxfmt --config ../../.oxfmtrc.json --write ${packageTarget}`],
      ["format:check", `oxfmt --config ../../.oxfmtrc.json --check ${packageTarget}`],
    ]) {
      const command = stringField(packageScripts, name);
      if (!command.includes(expected) || command.includes("packages/sytui-"))
        add(
          "SYTUI-PACKAGE-COMMAND",
          packageFile.path,
          `package ${name} command does not target its explicit src/test lanes`,
          `use ${expected}`,
        );
    }
    for (const name of ["preinstall", "install", "postinstall", "prepare"]) {
      if (name in packageScripts)
        add(
          "SYTUI-INSTALL-HOOK",
          packageFile.path,
          `lifecycle script ${name} is not offline-safe`,
          "remove install-time execution from the core package",
        );
    }
  }
}

function checkInternalEdges(dependencies, allowedDependencies, kind, packagePath, add) {
  Object.entries(dependencies).forEach(([dependency, version]) => {
    if (!dependency.startsWith("@sytui/")) return;
    if (allowedDependencies.includes(dependency) && version === "0.0.0") return;
    add("SYTUI-EDGE", packagePath, `${kind} edge ${dependency} invalid`, "use exact sibling pins");
  });
}

function checkNestedPolicy(input, add) {
  const rootConfig = input.lintConfigs.find((config) => config.path === NESTED_LINT_CONFIG);
  if (
    rootConfig === undefined ||
    !isRecord(rootConfig.value) ||
    !Array.isArray(rootConfig.value.extends) ||
    !rootConfig.value.extends.includes("../.oxlintrc.json")
  ) {
    add(
      "SYTUI-LINT-INHERITANCE",
      NESTED_LINT_CONFIG,
      "nested SyTUI lint does not inherit the root baseline",
      "extend the root Oxlint policy and add only stricter rules",
    );
  }
  for (const config of input.lintConfigs.filter(
    (candidate) => candidate.path !== NESTED_LINT_CONFIG,
  )) {
    if (
      !isRecord(config.value) ||
      !Array.isArray(config.value.extends) ||
      !config.value.extends.includes("../sytui-oxlint.json")
    ) {
      add(
        "SYTUI-LINT-INHERITANCE",
        config.path,
        "package lint config does not inherit the SyTUI policy",
        "extend ../sytui-oxlint.json",
      );
    }
    if (
      isRecord(config.value) &&
      ("ignores" in config.value ||
        "ignorePatterns" in config.value ||
        (JSON.stringify(config.value).includes('"off"') &&
          !isApprovedGeneratedDataException(config)))
    ) {
      add(
        "SYTUI-LINT-WEAKENING",
        config.path,
        "child lint config weakens or bypasses the inherited policy",
        "remove ignores and off-level overrides",
      );
    }
  }
  for (const path of input.formatterConfigs)
    add(
      "SYTUI-FORMATTER-SPLIT",
      path,
      "SyTUI adds a nested formatter authority",
      "use the SyPi root Oxfmt configuration",
    );
  if (input.rootFormatterText.length === 0)
    add(
      "SYTUI-FORMATTER-ROOT",
      ".oxfmtrc.json",
      "shared root formatter configuration is missing",
      "restore the root Oxfmt authority",
    );
}

function isApprovedGeneratedDataException(config) {
  return (
    config.path === "packages/sytui-core/.oxlintrc.json" &&
    Array.isArray(config.value?.overrides) &&
    config.value.overrides.length === 1 &&
    JSON.stringify(config.value.overrides[0]) ===
      JSON.stringify({
        files: ["src/unicode-data.ts"],
        rules: { "max-lines": "off" },
      })
  );
}

function checkSourcePolicy(sourceFiles, add) {
  const checks = [
    [
      /@ts-(?:ignore|nocheck)|eslint-disable|oxlint-disable/u,
      "SYTUI-SUPPRESSION",
      "inline suppression is forbidden",
      "fix the diagnostic or record a minimal reviewed exception",
    ],
    [
      /\bconsole\./u,
      "SYTUI-CONSOLE",
      "direct console output is forbidden",
      "use the project logger or typed diagnostic sink",
    ],
    [
      /catch\s*\{\s*\}/u,
      "SYTUI-CATCH",
      "empty catch is forbidden",
      "return or propagate a typed failure",
    ],
    [
      /@synthryn\/sypi|packages\/(?:ai|agent|coding-agent|extensions|storage)/iu,
      "SYTUI-SYPI-IMPORT",
      "SyTUI source imports SyPi implementation code",
      "depend only on the declared SyTUI graph",
    ],
    [
      /\bprocess\.env\b|\bfetch\s*\(|from\s+["']node:(?:net|http|https|tls)["']/u,
      "SYTUI-AMBIENT-IO",
      "deterministic SyTUI code reads ambient I/O",
      "inject the boundary or move it to a host package",
    ],
  ];
  for (const file of sourceFiles) {
    const lines = file.text.split("\n");
    lines.forEach((line, index) => {
      for (const [pattern, rule, message, remedy] of checks) {
        if (rule === "SYTUI-AMBIENT-IO" && AMBIENT_IO_BOUNDARY_FILES.has(file.path)) continue;
        if (pattern.test(line)) add(rule, `${file.path}:${index + 1}`, message, remedy);
      }
    });
  }
}

function checkLaneSourcePolicy(laneFiles, add) {
  const sourceFiles = laneFiles.filter(
    (file) =>
      CODE_EXTENSIONS.test(file.path) &&
      file.path !== "scripts/sytui/check-quality.mjs" &&
      file.path !== "scripts/sytui/check-quality.test.mjs",
  );
  const checks = [
    [
      /(?:^|\s|\/\/|\/\*)@ts-(?:ignore|nocheck)|(?:^|\s|\/\/|\/\*)(?:eslint-disable|oxlint-disable)(?:\b|[-:])/u,
      "SYTUI-SUPPRESSION",
      "inline suppression is forbidden",
      "fix the diagnostic or record a minimal reviewed exception",
    ],
    [
      /catch\s*\{\s*\}/u,
      "SYTUI-CATCH",
      "empty catch is forbidden",
      "return or propagate a typed failure",
    ],
    [
      /\b(?:from|import|require)\s*(?:\(\s*)?["']@synthryn\/sypi(?:["'/])/u,
      "SYTUI-SYPI-IMPORT",
      "SyTUI source imports SyPi implementation code",
      "depend only on the declared SyTUI graph",
    ],
  ];
  for (const file of sourceFiles) {
    const lines = file.text.split("\n");
    lines.forEach((line, index) => {
      for (const [pattern, rule, message, remedy] of checks) {
        if (pattern.test(line)) add(rule, `${file.path}:${index + 1}`, message, remedy);
      }
    });
  }
}

function checkOrchestrationBudgets(laneFiles, add) {
  const candidates = new Map(
    laneFiles
      .filter(
        (file) =>
          file.path.startsWith("scripts/sytui/") &&
          file.path.endsWith(".mjs") &&
          !file.path.endsWith(".test.mjs"),
      )
      .map((file) => [file.path, file]),
  );
  for (const [path, budget] of Object.entries(SYTUI_ORCHESTRATION_BUDGETS)) {
    const file = candidates.get(path);
    if (file === undefined) {
      add(
        "SYTUI-ORCHESTRATION-INVENTORY",
        path,
        "checked orchestration module is missing from the quality inventory",
        "restore the module or remove its checked baseline with an intentional split",
      );
      continue;
    }
    const statistics = sourceStatistics(file.text);
    const overLines = statistics.lines > budget.maxLines;
    const overComplexity = statistics.complexity > budget.maxComplexity;
    if (overLines || overComplexity) {
      const measurements = [
        `${statistics.lines} lines (limit ${budget.maxLines})`,
        `${statistics.complexity} complexity points (limit ${budget.maxComplexity})`,
      ];
      add(
        "SYTUI-ORCHESTRATION-BUDGET",
        path,
        `checked baseline exceeded: ${measurements.join(", ")}`,
        `split ${budget.nextSplit} before adding behavior; lower the baseline after the split`,
      );
    }
    candidates.delete(path);
  }
  for (const file of candidates.values()) {
    if (isGeneratedDataFile(file)) continue;
    add(
      "SYTUI-ORCHESTRATION-INVENTORY",
      file.path,
      "handwritten orchestration module is not in the checked baseline",
      "add its current size and complexity to SYTUI_ORCHESTRATION_BUDGETS before relying on it",
    );
  }
}

function sourceStatistics(text) {
  const masked = maskNonCode(text);
  const branchCount = (
    masked.match(/\b(?:if|for|while|switch|catch|case)\b|\?\?|&&|\|\||(?<!\?)\?(?![.?])/gu) ?? []
  ).length;
  return {
    lines: text.endsWith("\n") ? text.split("\n").length - 1 : text.split("\n").length,
    complexity: branchCount + 1,
  };
}

function maskNonCode(source) {
  let output = "";
  let mode = "code";
  let quote = "";
  for (let index = 0; index < source.length; index += 1) {
    const character = source[index];
    const next = source[index + 1];
    if (mode === "line-comment") {
      if (character === "\n") {
        mode = "code";
        output += "\n";
      } else output += " ";
      continue;
    }
    if (mode === "block-comment") {
      if (character === "*" && next === "/") {
        output += "  ";
        index += 1;
        mode = "code";
      } else output += character === "\n" ? "\n" : " ";
      continue;
    }
    if (mode === "string") {
      if (character === "\\") {
        output += "  ";
        if (index + 1 < source.length) {
          output += source[index + 1] === "\n" ? "\n" : " ";
          index += 1;
        }
      } else if (character === quote) {
        output += " ";
        mode = "code";
      } else output += character === "\n" ? "\n" : " ";
      continue;
    }
    if (character === "/" && next === "/") {
      output += "  ";
      index += 1;
      mode = "line-comment";
    } else if (character === "/" && next === "*") {
      output += "  ";
      index += 1;
      mode = "block-comment";
    } else if (character === "'" || character === '"' || character === "`") {
      output += " ";
      mode = "string";
      quote = character;
    } else output += character;
  }
  return output;
}

function isGeneratedDataFile(file) {
  return GENERATED_DATA_PATH.test(file.path) && GENERATED_DATA_HEADER.test(file.text);
}

function checkPolicyFiles(policyFiles, add) {
  for (const file of policyFiles) {
    if (!file.exists)
      add(
        "SYTUI-POLICY-RUNNER",
        file.path,
        "required policy runner is missing",
        "keep the boundary and typed-error gates present",
      );
  }
  const vectors = policyFiles.find((file) =>
    file.path.endsWith("error-policy-vectors.json"),
  )?.value;
  if (!Array.isArray(vectors) || vectors.length < 4)
    add(
      "SYTUI-ERROR-VECTORS",
      "scripts/sytui/error-policy-vectors.json",
      "typed failure vector corpus is incomplete",
      "keep representative refusal and recovery vectors",
    );
}

function checkSpecManifest(manifest, add) {
  const verification = verifyManifest(manifest);
  if (!verification.ok) {
    add(
      "SYTUI-SPEC-MANIFEST",
      "spec/sytui/manifest.json",
      `SyTUI contract manifest is not trusted (${verification.error.code})`,
      "restore the accepted manifest or publish a new trusted major.minor revision",
    );
  }
}

function packageReport(input, audit) {
  const rows = input.packageFiles.map((file) => {
    const dependencies = objectField(file.manifest, "dependencies");
    return `| ${file.directory} | ${stringField(file.manifest, "license")} | ${Object.keys(dependencies).toSorted().join(", ") || "none"} |`;
  });
  return [
    "# P0-08 package check report",
    "",
    `Gate: ${audit.pass ? "passed" : "failed"}`,
    "",
    "| package | license | inward dependencies |",
    "| --- | --- | --- |",
    ...rows,
    "",
    `Findings: ${audit.findings.length}`,
    "",
  ].join("\n");
}

function offlineReport(input, audit) {
  const lifecycleScripts = input.packageFiles.reduce((count, file) => {
    const scripts = objectField(file.manifest, "scripts");
    return (
      count +
      ["preinstall", "install", "postinstall", "prepare"].filter((name) => name in scripts).length
    );
  }, 0);
  const externalDependencies = input.packageFiles.reduce((count, file) => {
    const dependencies = {
      ...objectField(file.manifest, "dependencies"),
      ...objectField(file.manifest, "devDependencies"),
      ...objectField(file.manifest, "peerDependencies"),
    };
    return count + Object.keys(dependencies).filter((name) => !name.startsWith("@sytui/")).length;
  }, 0);
  return [
    "# P0-08 offline install report",
    "",
    `Gate: ${audit.pass ? "passed" : "failed"}`,
    "",
    "- external SyTUI package dependencies: 0",
    `- external dependency findings: ${externalDependencies}`,
    `- lifecycle install hooks: ${lifecycleScripts}`,
    "- network, credential, and native install hooks: 0 declared",
    "",
    "This is a manifest-level offline proof. It does not install packages or access a registry.",
    "",
  ].join("\n");
}

function suppressionReport(input, audit) {
  const suppressionFindings = audit.findings.filter((finding) =>
    ["SYTUI-SUPPRESSION", "SYTUI-CONSOLE", "SYTUI-CATCH", "SYTUI-AMBIENT-IO"].includes(
      finding.rule,
    ),
  );
  const rows = suppressionFindings.map(
    (finding) => `| ${finding.path} | ${finding.rule} | ${finding.message} |`,
  );
  return [
    "# P0-08 suppression audit",
    "",
    `Scanned ${input.sourceFiles.length} SyTUI package source/script files and ${input.laneFiles.length} non-package lane files.`,
    "",
    "| path | rule | finding |",
    "| --- | --- | --- |",
    ...(rows.length === 0 ? ["| none | none | no suppression or ambient-I/O findings |"] : rows),
    "",
    `Gate: ${suppressionFindings.length === 0 ? "passed" : "failed"}`,
    "",
  ].join("\n");
}

function walk(directory) {
  if (!existsSync(directory)) return [];
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === "node_modules" || entry.name === "dist" || entry.name === ".git") return [];
    const path = join(directory, entry.name);
    return entry.isDirectory() ? walk(path) : [path];
  });
}

function readText(path) {
  return readFileSync(path, "utf8");
}

function readJson(path) {
  const value = JSON.parse(readText(path));
  return value;
}

function readOptionalJson(path) {
  if (!existsSync(path)) return null;
  try {
    return readJson(path);
  } catch (error) {
    return { parseError: error instanceof Error ? error.message : String(error) };
  }
}

function objectField(value, key) {
  if (!isRecord(value) || !isRecord(value[key])) return {};
  return value[key];
}

function stringField(value, key) {
  const field = isRecord(value) ? value[key] : undefined;
  return typeof field === "string" ? field : "";
}

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function outputDirectory(args) {
  const index = args.indexOf("--report-dir");
  const directory = index >= 0 ? args[index + 1] : undefined;
  if (directory === undefined || directory.length === 0)
    throw new Error("usage: check-quality.mjs --report-dir <directory>");
  return directory;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const input = collectQualityInput();
  const audit = auditQuality(input);
  if (process.argv.includes("--report-dir"))
    writeQualityReports(input, audit, outputDirectory(process.argv.slice(2)));
  if (!audit.pass) {
    for (const finding of audit.findings)
      console.error(`${finding.path} ${finding.rule}: ${finding.message}; ${finding.remedy}`);
    process.exitCode = 1;
  } else {
    console.log(
      `sytui-quality: ${audit.packageCount} packages, ${audit.sourceCount} source/script files, no findings`,
    );
  }
}
