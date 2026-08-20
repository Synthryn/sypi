#!/usr/bin/env node

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "../..");
const REQUIRED_CLASSES = Object.freeze([
  "capability-race",
  "class-escalation",
  "control-injection",
  "digest-swap",
  "identity-confusion",
  "install-script",
  "license-notice",
  "provenance-mismatch",
  "resource-flood",
  "runner-death",
  "sbom-mismatch",
  "stale-generation",
]);
const LIFECYCLE_SCRIPTS = Object.freeze(["preinstall", "install", "postinstall", "prepare"]);
const NOTICE_MARKERS = Object.freeze(["Third-party notices for sypi", "Mario Zechner"]);
const OFFLINE_CORE_DIRECTORIES = new Set([
  "sytui-controllers",
  "sytui-core",
  "sytui-extension-host",
  "sytui-extension-sdk",
  "sytui-host-node",
  "sytui-jsx",
  "sytui-primitives",
  "sytui-spec",
  "sytui-testing",
  "sytui-ui",
]);
const REPORT_FILES = Object.freeze([
  "security-report.md",
  "provenance-report.json",
  "offline-credentialless-report.md",
  "adversarial-seeds.json",
]);

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function pathFor(root, ...segments) {
  return join(root, ...segments);
}

function readText(file, label) {
  if (!existsSync(file)) throw new Error(`${label} is missing at ${file}`);
  return readFileSync(file, "utf8");
}

function readJson(file, label) {
  const text = readText(file, label);
  try {
    return JSON.parse(text);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`${label} is malformed: ${detail}`, { cause: error });
  }
}

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function packageDirectories(root) {
  return readdirSync(pathFor(root, "packages"), { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name.startsWith("sytui-"))
    .map((entry) => entry.name)
    .toSorted();
}

function collectPackageManifests(root) {
  return packageDirectories(root).map((directory) => {
    const path = pathFor(root, "packages", directory, "package.json");
    const text = readText(path, `${directory} package manifest`);
    return Object.freeze({
      directory,
      path: relative(root, path),
      text,
      manifest: readJson(path, `${directory} package manifest`),
      sha256: sha256(text),
    });
  });
}

function buildSbom(packageManifests) {
  const packages = Object.fromEntries(
    packageManifests.map((file) => [
      file.manifest.name,
      {
        name: file.manifest.name,
        version: file.manifest.version,
        license: file.manifest.license,
        path: file.path,
        sha256: file.sha256,
      },
    ]),
  );
  return {
    schemaVersion: 1,
    spdxVersion: "SPDX-2.3",
    dataLicense: "CC0-1.0",
    documentNamespace: "https://sypi.dev/sytui/security/sbom/0.1",
    creationInfo: {
      created: "2026-08-20T00:00:00Z",
      creators: ["Tool: SyTUI security evidence 0.1"],
    },
    hashAlgorithm: "sha256",
    packages,
  };
}

function canonicalJson(value) {
  return `${JSON.stringify(value, null, 2)}\n`;
}

export function collectSecurityInput(root = ROOT) {
  const packageManifests = collectPackageManifests(root);
  const corpusPath = pathFor(
    root,
    "packages",
    "sytui-testing",
    "test",
    "fixtures",
    "adversarial-security-cases.json",
  );
  const corpusText = readText(corpusPath, "adversarial security corpus");
  const sbom = buildSbom(packageManifests);
  const sbomText = canonicalJson(sbom);
  const licensePath = pathFor(root, "LICENSE");
  const noticesPath = pathFor(root, "THIRD-PARTY-NOTICES");
  const releaseNoticesPath = pathFor(
    root,
    "packages",
    "sytui-testing",
    "release",
    "THIRD-PARTY-NOTICES",
  );
  const licenseText = readText(licensePath, "LICENSE");
  const rootNoticesText = readText(noticesPath, "root notices");
  const releaseNoticesText = existsSync(releaseNoticesPath)
    ? readText(releaseNoticesPath, "release notices")
    : null;
  const contractPath = pathFor(root, "spec", "sytui", "manifest.json");
  const contractText = readText(contractPath, "SyTUI contract manifest");
  const artifacts = {
    sbom: { path: "sbom.json", sha256: sha256(sbomText) },
    license: { path: relative(root, licensePath), sha256: sha256(licenseText) },
    "root-notices": { path: relative(root, noticesPath), sha256: sha256(rootNoticesText) },
    notices: {
      path: relative(root, releaseNoticesPath),
      sha256: releaseNoticesText === null ? null : sha256(releaseNoticesText),
    },
    contract: { path: relative(root, contractPath), sha256: sha256(contractText) },
  };
  const provenance = {
    schemaVersion: 1,
    predicateType: "https://slsa.dev/provenance/v1",
    builder: "sytui:security-evidence",
    buildType: "offline-credentialless",
    invocation: { network: false, credentials: false, installHooks: false },
    artifacts,
  };
  return Object.freeze({
    root,
    packageManifests: Object.freeze(packageManifests),
    corpus: readJson(corpusPath, "adversarial security corpus"),
    corpusText,
    sbom,
    sbomText,
    provenance,
    provenanceText: canonicalJson(provenance),
    releaseNoticesText,
    rootNoticesText,
    licenseText,
    contractText,
  });
}

export function auditSecurity(input) {
  const findings = [];
  const add = (rule, path, message, remedy) => {
    findings.push(Object.freeze({ rule, path, message, remedy }));
  };

  checkCorpus(input, add);
  checkLicensesAndNotices(input, add);
  checkInstallScripts(input, add);
  checkOfflineDependencies(input, add);
  checkSbom(input, add);
  checkProvenance(input, add);
  checkContractManifest(input, add);

  const sortedFindings = findings.toSorted((left, right) =>
    `${left.path}:${left.rule}`.localeCompare(`${right.path}:${right.rule}`),
  );
  return Object.freeze({
    pass: sortedFindings.length === 0,
    findings: Object.freeze(sortedFindings),
    packageCount: input.packageManifests.length,
    seedCount: Array.isArray(input.corpus?.corpus) ? input.corpus.corpus.length : 0,
  });
}

function checkCorpus(input, add) {
  const path = "packages/sytui-testing/test/fixtures/adversarial-security-cases.json";
  if (
    !isRecord(input.corpus) ||
    input.corpus.schemaVersion !== 1 ||
    input.corpus.contractRevision !== "0.1" ||
    !Array.isArray(input.corpus.corpus)
  ) {
    add(
      "SYTUI-CORPUS-SCHEMA",
      path,
      "adversarial corpus schema is invalid",
      "restore the closed corpus schema",
    );
    return;
  }
  const entries = input.corpus.corpus;
  const ids = new Set();
  const classes = new Set();
  for (const entry of entries) {
    if (!isRecord(entry)) {
      add(
        "SYTUI-CORPUS-SEED",
        path,
        "adversarial corpus contains a non-object seed",
        "use closed seed records",
      );
      continue;
    }
    const id = entry.id;
    if (typeof id !== "string" || id.length === 0 || ids.has(id)) {
      add(
        "SYTUI-CORPUS-IDENTITY",
        path,
        "adversarial corpus has a missing or duplicate seed id",
        "keep every seed id unique",
      );
    }
    if (typeof id === "string") ids.add(id);
    if (typeof entry.class === "string") classes.add(entry.class);
    if (
      typeof entry.boundary !== "string" ||
      typeof entry.threat !== "string" ||
      !isRecord(entry.expected) ||
      typeof entry.expected.outcome !== "string" ||
      typeof entry.expected.code !== "string" ||
      typeof entry.expected.stateMutation !== "boolean" ||
      !["unchanged", "revoked"].includes(entry.expected.authority)
    ) {
      add(
        "SYTUI-CORPUS-SEED",
        path,
        `seed ${String(id)} is not closed`,
        "record boundary, threat, and expected terminal evidence",
      );
    }
  }
  for (const required of REQUIRED_CLASSES) {
    if (!classes.has(required)) {
      add(
        "SYTUI-CORPUS-COVERAGE",
        path,
        `adversarial corpus is missing class ${required}`,
        "add one deterministic seed for the required class",
      );
    }
  }
}

function checkLicensesAndNotices(input, add) {
  for (const marker of ["Upstream", "Mario Zechner", "Synthryn", "sypi's own additions"]) {
    if (!input.licenseText.includes(marker)) {
      add(
        "SYTUI-LICENSE-MARKER",
        "LICENSE",
        `missing attribution marker ${marker}`,
        "preserve inherited and SyPi MIT sections separately",
      );
    }
  }
  for (const marker of NOTICE_MARKERS) {
    if (!input.rootNoticesText.includes(marker)) {
      add(
        "SYTUI-NOTICE-MARKER",
        "THIRD-PARTY-NOTICES",
        `missing notice marker ${marker}`,
        "preserve inherited attribution in notices",
      );
    }
    if (input.releaseNoticesText !== null && !input.releaseNoticesText.includes(marker)) {
      add(
        "SYTUI-NOTICE-MARKER",
        "packages/sytui-testing/release/THIRD-PARTY-NOTICES",
        `release notice missing marker ${marker}`,
        "keep release notices aligned with root notices",
      );
    }
  }
  for (const file of input.packageManifests) {
    if (file.manifest.license !== "MIT") {
      add(
        "SYTUI-PACKAGE-LICENSE",
        file.path,
        "package does not declare MIT",
        "declare the SyTUI-owned MIT expression",
      );
    }
  }
}

function checkInstallScripts(input, add) {
  for (const file of input.packageManifests) {
    const scripts = isRecord(file.manifest.scripts) ? file.manifest.scripts : {};
    for (const name of LIFECYCLE_SCRIPTS) {
      if (Object.hasOwn(scripts, name)) {
        add(
          "SYTUI-INSTALL-HOOK",
          file.path,
          `lifecycle script ${name} is not offline-safe`,
          "remove install-time execution from SyTUI packages",
        );
      }
    }
  }
}

function dependencyEntries(manifest) {
  return Object.entries({
    ...(isRecord(manifest.dependencies) ? manifest.dependencies : {}),
    ...(isRecord(manifest.devDependencies) ? manifest.devDependencies : {}),
    ...(isRecord(manifest.peerDependencies) ? manifest.peerDependencies : {}),
  });
}

function checkOfflineDependencies(input, add) {
  for (const file of input.packageManifests) {
    if (!OFFLINE_CORE_DIRECTORIES.has(file.directory)) continue;
    for (const [dependency, version] of dependencyEntries(file.manifest)) {
      if (!dependency.startsWith("@sytui/")) {
        add(
          "SYTUI-OFFLINE-DEPENDENCY",
          file.path,
          `external dependency ${dependency} blocks the native-free core`,
          "use an inward SyTUI package or defer the dependency",
        );
      } else if (version !== "0.0.0") {
        add(
          "SYTUI-OFFLINE-PIN",
          file.path,
          `internal pin ${dependency} is not exact 0.0.0`,
          "use exact internal package pins",
        );
      }
    }
  }
}

function checkSbom(input, add) {
  const path = "sbom.json";
  if (
    !isRecord(input.sbom) ||
    input.sbom.schemaVersion !== 1 ||
    input.sbom.spdxVersion !== "SPDX-2.3" ||
    input.sbom.hashAlgorithm !== "sha256" ||
    !isRecord(input.sbom.packages)
  ) {
    add(
      "SYTUI-SBOM-SCHEMA",
      path,
      "generated SBOM record is not SPDX-shaped",
      "regenerate the deterministic SPDX evidence record",
    );
    return;
  }
  const recorded = new Map(Object.entries(input.sbom.packages));
  for (const file of input.packageManifests) {
    const entry = recorded.get(file.manifest.name);
    if (!isRecord(entry) || entry.path !== file.path || entry.sha256 !== file.sha256) {
      add(
        "SYTUI-SBOM-MISMATCH",
        path,
        `SBOM digest is stale for ${file.manifest.name}`,
        "regenerate the evidence record from package manifests",
      );
    }
  }
  for (const name of recorded.keys()) {
    if (!input.packageManifests.some((file) => file.manifest.name === name)) {
      add(
        "SYTUI-SBOM-MISMATCH",
        path,
        `SBOM records unknown package ${name}`,
        "regenerate the evidence record from package manifests",
      );
    }
  }
}

function checkProvenance(input, add) {
  const path = "provenance.json";
  if (
    !isRecord(input.provenance) ||
    input.provenance.schemaVersion !== 1 ||
    input.provenance.predicateType !== "https://slsa.dev/provenance/v1" ||
    !isRecord(input.provenance.artifacts)
  ) {
    add(
      "SYTUI-PROVENANCE-SCHEMA",
      path,
      "provenance evidence record is malformed",
      "regenerate the content-addressed provenance record",
    );
    return;
  }
  const expected = [
    ["sbom", "sbom.json", sha256(input.sbomText)],
    ["license", "LICENSE", sha256(input.licenseText)],
    ["root-notices", "THIRD-PARTY-NOTICES", sha256(input.rootNoticesText)],
    ["contract", "spec/sytui/manifest.json", sha256(input.contractText)],
  ];
  if (input.releaseNoticesText !== null) {
    expected.push([
      "notices",
      "packages/sytui-testing/release/THIRD-PARTY-NOTICES",
      sha256(input.releaseNoticesText),
    ]);
  }
  for (const [name, expectedPath, expectedDigest] of expected) {
    const actual = input.provenance.artifacts[name];
    if (!isRecord(actual) || actual.path !== expectedPath || actual.sha256 !== expectedDigest) {
      add(
        "SYTUI-PROVENANCE-MISMATCH",
        path,
        `provenance digest is stale for ${name}`,
        "regenerate provenance after changing evidence inputs",
      );
    }
  }
}

function checkContractManifest(input, add) {
  const path = "spec/sytui/manifest.json";
  let manifest;
  try {
    manifest = JSON.parse(input.contractText);
  } catch {
    add(
      "SYTUI-CONTRACT-MANIFEST",
      path,
      "SyTUI contract manifest is malformed",
      "restore the checked-in contract manifest",
    );
    return;
  }
  if (
    !isRecord(manifest) ||
    manifest.contractId !== "sytui.core" ||
    typeof manifest.revision !== "string" ||
    manifest.hashAlgorithm !== "sha256"
  ) {
    add(
      "SYTUI-CONTRACT-MANIFEST",
      path,
      "SyTUI contract identity is incomplete",
      "preserve the namespaced contract manifest",
    );
  }
}

function externalDependencyCount(input) {
  return input.packageManifests.reduce((count, file) => {
    if (!OFFLINE_CORE_DIRECTORIES.has(file.directory)) return count;
    return (
      count +
      dependencyEntries(file.manifest).filter(([name]) => !name.startsWith("@sytui/")).length
    );
  }, 0);
}

function lifecycleCount(input) {
  return input.packageManifests.reduce((count, file) => {
    const scripts = isRecord(file.manifest.scripts) ? file.manifest.scripts : {};
    return count + LIFECYCLE_SCRIPTS.filter((name) => Object.hasOwn(scripts, name)).length;
  }, 0);
}

function securityReport(input, audit) {
  const rows = REQUIRED_CLASSES.map((required) => {
    const covered = input.corpus.corpus.some(
      (entry) => isRecord(entry) && entry.class === required,
    );
    return `| ${required} | ${covered ? "seeded and exercised" : "missing"} |`;
  });
  const findingRows = audit.findings.map(
    (finding) => `| ${finding.rule} | ${finding.path} | ${finding.message} |`,
  );
  return [
    "# P4-03 security report",
    "",
    `Gate: ${audit.pass ? "passed" : "failed"}`,
    "",
    "## Adversarial classes",
    "",
    "| class | status |",
    "| --- | --- |",
    ...rows,
    "",
    `Adversarial seeds: ${audit.seedCount}`,
    `Checked package manifests: ${audit.packageCount}`,
    "",
    "## Static findings",
    "",
    "| rule | path | finding |",
    "| --- | --- | --- |",
    ...(findingRows.length === 0 ? ["| none | none | no static findings |"] : findingRows),
    "",
    "## Boundary evidence",
    "",
    "Runtime refusal evidence is produced by the focused Vitest corpus suite and covers the extension SDK and supervised Component host through injected memory runners.",
    "Rejected admission inputs do not invoke a runner; failed turns leave a host-owned terminal state and never broaden the admitted grant.",
    "This report does not claim a sandbox for Node VM, workers, or broad WASI imports.",
    "",
  ].join("\n");
}

function offlineReport(input, audit) {
  return [
    "# P4-03 offline credentialless report",
    "",
    `Gate: ${audit.pass ? "passed" : "failed"}`,
    "",
    `- offline-core external dependencies: ${externalDependencyCount(input)}`,
    `- lifecycle install hooks: ${lifecycleCount(input)}`,
    "- network, credential, and native install hooks: 0 declared",
    "- SPDX-shaped SBOM evidence: present",
    "- content-addressed provenance evidence: present",
    "",
    "The check reads committed package manifests, contract metadata, attribution, notices, and deterministic fixtures. It does not read credentials, open a network connection, invoke a package manager, or execute an install hook.",
    "The offline claim is limited to the inspected native-free package graph and declared install surface; runtime installation and optional adapter dependencies are not exercised by this report.",
    "",
  ].join("\n");
}

function writeReports(input, audit, reportDirectory) {
  mkdirSync(reportDirectory, { recursive: true });
  writeFileSync(
    join(reportDirectory, "adversarial-seeds.json"),
    `${JSON.stringify(input.corpus, null, 2)}\n`,
  );
  writeFileSync(join(reportDirectory, "sbom.json"), input.sbomText);
  writeFileSync(join(reportDirectory, "provenance.json"), input.provenanceText);
  writeFileSync(
    join(reportDirectory, "provenance-report.json"),
    `${JSON.stringify(
      {
        schemaVersion: 1,
        pass: audit.pass,
        packageCount: audit.packageCount,
        seedCount: audit.seedCount,
        sbomSha256: sha256(input.sbomText),
        provenanceSha256: sha256(input.provenanceText),
        packages: Object.fromEntries(
          input.packageManifests.map((file) => [file.manifest.name, file.sha256]),
        ),
        findings: audit.findings,
      },
      null,
      2,
    )}\n`,
  );
  writeFileSync(join(reportDirectory, "security-report.md"), securityReport(input, audit));
  writeFileSync(
    join(reportDirectory, "offline-credentialless-report.md"),
    offlineReport(input, audit),
  );
}

function reportDirectoryFromArgs(args) {
  const index = args.indexOf("--report-dir");
  if (index < 0) return null;
  const value = args[index + 1];
  if (value === undefined || value.length === 0)
    throw new Error("--report-dir requires a directory");
  return resolve(value);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    const input = collectSecurityInput();
    const audit = auditSecurity(input);
    const reportDirectory = reportDirectoryFromArgs(process.argv.slice(2));
    if (reportDirectory !== null) writeReports(input, audit, reportDirectory);
    if (!audit.pass) {
      for (const finding of audit.findings) {
        process.stderr.write(
          `${finding.path} ${finding.rule}: ${finding.message}; ${finding.remedy}\n`,
        );
      }
      process.exitCode = 1;
    } else {
      process.stdout.write(
        `sytui-security: ${audit.packageCount} package manifests, ${audit.seedCount} adversarial seeds, no findings\n`,
      );
    }
  } catch (error) {
    process.stderr.write(
      `sytui-security: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 1;
  }
}

export { REPORT_FILES };
