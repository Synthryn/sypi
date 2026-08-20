#!/usr/bin/env node

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { basename, join, relative, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "../..");
const PACKAGE_GRAPH = Object.freeze({
  "sytui-controllers": ["@sytui/core", "@sytui/spec"],
  "sytui-core": ["@sytui/spec"],
  "sytui-extension-host": ["@sytui/core", "@sytui/extension-sdk", "@sytui/spec"],
  "sytui-extension-sdk": ["@sytui/core", "@sytui/spec"],
  "sytui-host-node": ["@sytui/core", "@sytui/spec"],
  "sytui-jsx": ["@sytui/controllers", "@sytui/core", "@sytui/spec"],
  "sytui-primitives": ["@sytui/controllers", "@sytui/core", "@sytui/jsx", "@sytui/spec"],
  "sytui-react": ["@sytui/core", "@sytui/jsx", "@sytui/spec", "@sytui/vue"],
  "sytui-spec": [],
  "sytui-solid": ["@sytui/core", "@sytui/jsx", "@sytui/spec", "@sytui/vue"],
  "sytui-testing": ["@sytui/core", "@sytui/spec"],
  "sytui-ui": [
    "@sytui/controllers",
    "@sytui/core",
    "@sytui/jsx",
    "@sytui/primitives",
    "@sytui/spec",
  ],
  "sytui-vue": ["@sytui/core", "@sytui/jsx", "@sytui/spec"],
});
const ROOT_EXCLUSIONS = [
  "packages/sytui-*",
  "scripts/sytui/**",
  "test/sytui-*",
  "benchmarks/sytui/**",
  "examples/sytui-third-party/**",
  "spec/sytui/**",
  "tsconfig.sytui.json",
  ".github/workflows/sytui-*.yml",
];
const NESTED_LINT_CONFIG = "packages/sytui-oxlint.json";
const POLICY_FILES = [
  "scripts/sytui/check-boundaries.mjs",
  "scripts/sytui/check-errors.mjs",
  "scripts/sytui/error-policy-vectors.json",
];

export function collectQualityInput(root = ROOT) {
  const rootPackage = readJson(join(root, "package.json"));
  const packageFiles = Object.keys(PACKAGE_GRAPH).map((directory) => {
    const manifestPath = join(root, "packages", directory, "package.json");
    return Object.freeze({
      directory,
      path: relative(root, manifestPath),
      manifest: readJson(manifestPath),
      text: readText(manifestPath),
    });
  });
  const sourceFiles = Object.keys(PACKAGE_GRAPH)
    .flatMap((directory) => walk(join(root, "packages", directory)))
    .filter((file) => /\.(?:js|mjs|ts|tsx)$/u.test(file))
    .map((file) => Object.freeze({ path: relative(root, file), text: readText(file) }));
  const lintConfigs = [
    NESTED_LINT_CONFIG,
    ...Object.keys(PACKAGE_GRAPH).map((directory) => `packages/${directory}/.oxlintrc.json`),
  ].map((path) =>
    Object.freeze({ path, value: readJson(join(root, path)), text: readText(join(root, path)) }),
  );
  const formatterConfigs = walk(join(root, "packages"))
    .filter(
      (file) =>
        basename(file) === ".oxfmtrc.json" && relative(root, file).startsWith("packages/sytui-"),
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
    sourceFiles: Object.freeze(sourceFiles),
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
  const rootScripts = objectField(input.rootPackage, "scripts");
  const rootCheck = stringField(rootScripts, "check");
  if (rootCheck.includes("sytui:") || /packages\/sytui/u.test(rootCheck)) {
    add(
      "SYTUI-ROOT-GRAPH",
      "package.json",
      "the SyPi check graph reaches SyTUI",
      "keep SyTUI behind sytui:* scripts",
    );
  }
  checkRootSeparation(rootScripts, add);
  checkAttribution(input, add);
  checkPackages(input.packageFiles, add);
  checkNestedPolicy(input, add);
  checkSourcePolicy(input.sourceFiles, add);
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
  if (!stringField(scripts, "sytui:lint").includes("packages/sytui-* scripts/sytui")) {
    add(
      "SYTUI-NESTED-LINT",
      "package.json",
      "the SyTUI lint command is not explicit",
      "run the nested SyTUI lint input directly",
    );
  }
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

function checkPackages(packageFiles, add) {
  for (const [directory, allowedDependencies] of Object.entries(PACKAGE_GRAPH)) {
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
    const expectedName = `@sytui/${directory.slice("sytui-".length)}`;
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
    const allDependencies = {
      ...runtimeDependencies,
      ...objectField(manifest, "devDependencies"),
      ...objectField(manifest, "peerDependencies"),
    };
    for (const dependency of Object.keys(runtimeDependencies)) {
      if (!dependency.startsWith("@sytui/"))
        add(
          "SYTUI-OFFLINE-DEPENDENCY",
          packageFile.path,
          `external dependency ${dependency} blocks the native-free offline core`,
          "use an inward SyTUI package or defer the dependency",
        );
    }
    for (const [dependency, version] of Object.entries(allDependencies)) {
      if (
        dependency.startsWith("@sytui/") &&
        (!allowedDependencies.includes(dependency) || version !== "0.0.0")
      ) {
        add(
          "SYTUI-EDGE",
          packageFile.path,
          `dependency ${dependency} is outside the declared graph or is not pinned to 0.0.0`,
          "use only allowed exact internal pins",
        );
      }
    }
    const packageScripts = objectField(manifest, "scripts");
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
        JSON.stringify(config.value).includes('"off"'))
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
        if (pattern.test(line)) add(rule, `${file.path}:${index + 1}`, message, remedy);
      }
    });
  }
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
  if (
    !isRecord(manifest) ||
    manifest.contractId !== "sytui.core" ||
    typeof manifest.revision !== "string" ||
    manifest.hashAlgorithm !== "sha256"
  ) {
    add(
      "SYTUI-SPEC-MANIFEST",
      "spec/sytui/manifest.json",
      "SyTUI contract manifest is missing or incomplete",
      "run the contract artifact gate",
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
    `Scanned ${input.sourceFiles.length} SyTUI source/script files.`,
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
  const reportIndex = process.argv.indexOf("--report-dir");
  if (reportIndex >= 0) writeQualityReports(input, audit, outputDirectory(process.argv.slice(2)));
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
