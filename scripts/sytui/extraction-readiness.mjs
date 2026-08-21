#!/usr/bin/env node

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "../..");
const PACKAGE_DIRECTORY_PREFIX = "sytui-";
const CONSUMER_DIRECTORIES = Object.freeze([
  "examples/sytui-third-party",
  "examples/sytui-second-consumer",
]);
const ORACLE_DIRECTORY = "examples/sytui-independent-conformance";
const SOURCE_EXTENSIONS = new Set([".cjs", ".js", ".jsx", ".mjs", ".ts", ".tsx"]);
const IMPORT_RE = /\b(?:from|import)\s*(?:\(\s*)?["']([^"']+)["']/gu;
const PACKAGE_PATH_RE = /(?:^|["'`])(?:\.\.\/)+packages\/sytui-[^/"'`\s]+/gu;
const SYPI_IMPORT_RE = /(?:@synthryn\/sypi|@sypi\/|packages\/coding-agent|packages\/tui)/u;
const SCHEMA_VERSION = 1;
const compareStrings = (left, right) => left.localeCompare(right);

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function readJson(path, label) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`${label} is malformed: ${detail}`, { cause: error });
  }
}

function walk(directory) {
  if (!existsSync(directory)) return [];
  const files = [];
  for (const entry of readdirSync(directory, { withFileTypes: true }).toSorted((a, b) =>
    a.name.localeCompare(b.name),
  )) {
    if (entry.name === "node_modules" || entry.name === "dist" || entry.name === ".cache") continue;
    const path = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...walk(path));
    else if (SOURCE_EXTENSIONS.has(path.slice(path.lastIndexOf(".")))) files.push(path);
  }
  return files;
}

function relativePath(root, path) {
  return relative(root, path).split("\\").join("/");
}

function dependencyEntries(manifest) {
  const fields = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"];
  return fields.flatMap((field) =>
    Object.entries(isRecord(manifest[field]) ? manifest[field] : {}).map(([name, version]) => ({
      field,
      name,
      version,
    })),
  );
}

function packageDirectories(root) {
  const directory = join(root, "packages");
  if (!existsSync(directory)) return [];
  return readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name.startsWith(PACKAGE_DIRECTORY_PREFIX))
    .map((entry) => entry.name)
    .toSorted(compareStrings);
}

export function collectPackageInventory(root = ROOT) {
  return packageDirectories(root).map((directory) => {
    const path = join(root, "packages", directory, "package.json");
    const manifest = readJson(path, `${directory} package.json`);
    return Object.freeze({
      directory,
      path: relativePath(root, path),
      name: manifest.name,
      version: manifest.version,
      private: manifest.private === true,
      files: Array.isArray(manifest.files) ? [...manifest.files].toSorted(compareStrings) : [],
      exports: manifest.exports ?? null,
      dependencies: dependencyEntries(manifest),
      manifest,
    });
  });
}

function evaluateExports(packageInfo) {
  const findings = [];
  const exportsValue = packageInfo.exports;
  if (!isRecord(exportsValue)) {
    findings.push({ code: "PUBLIC_EXPORTS_MISSING", package: packageInfo.name });
    return findings;
  }
  for (const key of Object.keys(exportsValue).toSorted(compareStrings)) {
    const value = exportsValue[key];
    if (
      (key !== "." && !key.startsWith("./")) ||
      key.includes("..") ||
      key.includes("*") ||
      key.startsWith("./src")
    ) {
      findings.push({ code: "PUBLIC_EXPORT_PATH", package: packageInfo.name, path: key });
    }
    const targets = isRecord(value) ? Object.values(value) : [value];
    for (const target of targets) {
      if (
        typeof target !== "string" ||
        (!target.startsWith("./dist/") && target !== "./package.json")
      ) {
        findings.push({
          code: "PUBLIC_EXPORT_TARGET",
          package: packageInfo.name,
          path: key,
          target,
        });
      }
    }
  }
  if (!Object.hasOwn(exportsValue, ".")) {
    findings.push({ code: "PUBLIC_ROOT_EXPORT_MISSING", package: packageInfo.name });
  }
  if (exportsValue["./package.json"] !== "./package.json") {
    findings.push({ code: "PUBLIC_PACKAGE_METADATA_EXPORT_MISSING", package: packageInfo.name });
  }
  if (!packageInfo.files.includes("dist") || !packageInfo.files.includes("README.md")) {
    findings.push({ code: "PACKAGE_FILES_INCOMPLETE", package: packageInfo.name });
  }
  return findings;
}

export function evaluatePublicExports(packages) {
  return packages.flatMap(evaluateExports);
}

export function evaluateDependencyClosure(packages) {
  const byName = new Map(packages.map((packageInfo) => [packageInfo.name, packageInfo]));
  const findings = [];
  const edges = [];
  for (const packageInfo of packages) {
    for (const dependency of packageInfo.dependencies) {
      if (!dependency.name.startsWith("@sytui/")) continue;
      edges.push({ from: packageInfo.name, to: dependency.name, field: dependency.field });
      if (!byName.has(dependency.name)) {
        findings.push({
          code: "INTERNAL_DEPENDENCY_MISSING",
          from: packageInfo.name,
          to: dependency.name,
        });
      }
      if (dependency.version !== "0.0.0") {
        findings.push({
          code: "INTERNAL_DEPENDENCY_NOT_LOCKSTEP",
          from: packageInfo.name,
          to: dependency.name,
          version: dependency.version,
        });
      }
    }
  }

  const adjacency = new Map(packages.map((packageInfo) => [packageInfo.name, new Set()]));
  for (const edge of edges) adjacency.get(edge.from)?.add(edge.to);
  const cycles = [];
  const visiting = new Set();
  const visited = new Set();
  const stack = [];
  function visit(name) {
    if (visiting.has(name)) {
      const start = stack.indexOf(name);
      cycles.push([...stack.slice(start), name]);
      return;
    }
    if (visited.has(name)) return;
    visiting.add(name);
    stack.push(name);
    for (const dependency of adjacency.get(name) ?? []) visit(dependency);
    stack.pop();
    visiting.delete(name);
    visited.add(name);
  }
  for (const packageInfo of packages) visit(packageInfo.name);
  for (const cycle of cycles) findings.push({ code: "INTERNAL_DEPENDENCY_CYCLE", cycle });

  const closure = Object.fromEntries(
    packages.map((packageInfo) => {
      const reachable = new Set();
      const pending = [...(adjacency.get(packageInfo.name) ?? [])];
      while (pending.length > 0) {
        const name = pending.shift();
        if (name === undefined || name === packageInfo.name || reachable.has(name)) continue;
        reachable.add(name);
        pending.push(...(adjacency.get(name) ?? []));
      }
      return [packageInfo.name, [...reachable].toSorted(compareStrings)];
    }),
  );
  return {
    edges: edges.toSorted((left, right) =>
      `${left.from}:${left.to}`.localeCompare(`${right.from}:${right.to}`),
    ),
    closure,
    cycles,
    findings,
  };
}

function importRecords(root, directory) {
  const absoluteDirectory = join(root, directory);
  const records = [];
  for (const file of walk(absoluteDirectory)) {
    const source = readFileSync(file, "utf8");
    for (const match of source.matchAll(IMPORT_RE)) {
      records.push({ file: relativePath(root, file), specifier: match[1] });
    }
    if (PACKAGE_PATH_RE.test(source)) {
      records.push({ file: relativePath(root, file), specifier: "<relative SyTUI package path>" });
    }
    PACKAGE_PATH_RE.lastIndex = 0;
  }
  return records.toSorted((left, right) =>
    `${left.file}:${left.specifier}`.localeCompare(`${right.file}:${right.specifier}`),
  );
}

function packageExportKey(specifier) {
  const match = /^(?<name>@sytui\/[a-z0-9-]+)(?<subpath>\/.*)?$/u.exec(specifier);
  if (match === null) return null;
  return {
    name: match.groups.name,
    key: match.groups.subpath === undefined ? "." : `.${match.groups.subpath}`,
  };
}

export function evaluateImports(packages, records, kind) {
  const byName = new Map(packages.map((packageInfo) => [packageInfo.name, packageInfo]));
  const findings = [];
  const imports = records.map((record) => {
    const parsed = packageExportKey(record.specifier);
    if (record.specifier.startsWith("<relative")) {
      findings.push({ code: "PRIVATE_PACKAGE_IMPORT", kind, ...record });
      return { ...record, public: false };
    }
    if (parsed === null) {
      if (SYPI_IMPORT_RE.test(record.specifier))
        findings.push({ code: "SYPI_IMPORT", kind, ...record });
      return { ...record, public: false };
    }
    const packageInfo = byName.get(parsed.name);
    const isPublic =
      packageInfo !== undefined &&
      isRecord(packageInfo.exports) &&
      Object.hasOwn(packageInfo.exports, parsed.key);
    if (!isPublic) findings.push({ code: "UNEXPORTED_PUBLIC_IMPORT", kind, ...record });
    return { ...record, public: isPublic, package: parsed.name, export: parsed.key };
  });
  return { imports, findings };
}

function evaluatePackedConsumer(root, directory, packages) {
  const packagePath = join(root, directory, "package.json");
  const manifest = readJson(packagePath, `${directory} package.json`);
  const records = importRecords(root, directory);
  const imports = evaluateImports(packages, records, directory);
  const relativePaths = records.filter((record) => record.specifier.startsWith("<relative"));
  const buildConfigPath = join(root, directory, "tsconfig.build.json");
  const buildConfigText = existsSync(buildConfigPath) ? readFileSync(buildConfigPath, "utf8") : "";
  const usesWorkspaceDist = /packages\/sytui-[^/"']+\/dist/u.test(buildConfigText);
  const hasPackScript = typeof manifest.scripts?.["sytui:pack"] === "string";
  const blockers = [];
  if (imports.findings.length > 0) blockers.push(...imports.findings);
  if (relativePaths.length > 0 || usesWorkspaceDist) {
    blockers.push({
      code: "WORKSPACE_PACKAGE_PATH",
      directory,
      remedy: "build and install packed SyTUI artifacts",
    });
  }
  if (!hasPackScript) blockers.push({ code: "PACK_SCRIPT_MISSING", directory });
  return {
    directory,
    package: manifest.name,
    publicImports: [
      ...new Set(
        imports.imports.filter((record) => record.public).map((record) => record.specifier),
      ),
    ].toSorted(compareStrings),
    privateImportFindings: imports.findings,
    usesWorkspaceDist,
    hasPackScript,
    status: blockers.length === 0 ? "ready-for-packed-check" : "blocked",
    blockers,
  };
}

export function evaluateIndependentOracle(root = ROOT) {
  const records = importRecords(root, ORACLE_DIRECTORY);
  const findings = [];
  for (const record of records) {
    if (record.specifier.startsWith("<relative") || SYPI_IMPORT_RE.test(record.specifier)) {
      findings.push({ code: "ORACLE_PRIVATE_IMPORT", ...record });
    }
  }
  return {
    directory: ORACLE_DIRECTORY,
    imports: records,
    status: findings.length === 0 ? "verified-static-boundary" : "blocked",
    findings,
    vectorExecution: "not-evaluated-by-inventory",
  };
}

export function evaluateSyPiBoundary(root = ROOT, packages = collectPackageInventory(root)) {
  const nonSytuiDirectories = readdirSync(join(root, "packages"), { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith(PACKAGE_DIRECTORY_PREFIX))
    .map((entry) => entry.name)
    .toSorted(compareStrings);
  const records = nonSytuiDirectories.flatMap((directory) =>
    importRecords(root, `packages/${directory}/src`),
  );
  const imports = evaluateImports(packages, records, "sypi");
  const findings = imports.findings.filter((finding) =>
    ["PRIVATE_PACKAGE_IMPORT", "UNEXPORTED_PUBLIC_IMPORT"].includes(finding.code),
  );
  return {
    status: findings.length === 0 ? "verified-static-boundary" : "blocked",
    imports: imports.imports.filter((record) => record.package !== undefined),
    findings,
  };
}

function criteria(dependency, exports, consumers, oracle, sypiBoundary) {
  const staticBoundary = dependency.findings.length === 0 && exports.length === 0;
  return [
    {
      id: "public-boundary",
      status:
        staticBoundary && oracle.findings.length === 0 && sypiBoundary.findings.length === 0
          ? "passed"
          : "blocked",
      evidence: "static package graph, explicit exports, and import scan",
    },
    {
      id: "packed-consumers",
      status: consumers.every((consumer) => consumer.status === "ready-for-packed-check")
        ? "passed"
        : "blocked",
      evidence: "consumer manifests and workspace path scan; no pack/install is performed",
      remedy: "build and install both consumers from packed SyTUI artifacts",
    },
    {
      id: "independent-conformance",
      status: oracle.findings.length === 0 ? "not-evaluated" : "blocked",
      evidence: oracle.vectorExecution,
      remedy:
        "run the independent oracle against semantic, frame, transaction, and recovery vectors",
    },
    ...[
      ["release-candidates", "P5-03 receipts are not consumed by this inventory"],
      ["contract-window", "30-day contract evidence is not consumed by this inventory"],
      ["severity-defects", "severity-0/1 defect evidence is not consumed by this inventory"],
      ["install-matrix", "OS/architecture install evidence is not consumed by this inventory"],
      [
        "documentation",
        "TECH/API/support/migration completeness is not consumed by this inventory",
      ],
    ].map(([id, evidence]) => ({ id, status: "not-evaluated", evidence })),
    {
      id: "move-only-ownership",
      status: "not-evaluated",
      evidence: "this check performs no extraction or repository mutation",
    },
  ];
}

export function collectExtractionInventory(root = ROOT) {
  const packages = collectPackageInventory(root);
  const dependency = evaluateDependencyClosure(packages);
  const exports = evaluatePublicExports(packages);
  const consumers = CONSUMER_DIRECTORIES.map((directory) =>
    evaluatePackedConsumer(root, directory, packages),
  );
  const oracle = evaluateIndependentOracle(root);
  const sypiBoundary = evaluateSyPiBoundary(root, packages);
  const blockers = [
    ...dependency.findings,
    ...exports,
    ...consumers.flatMap((consumer) => consumer.blockers),
    ...oracle.findings,
    ...sypiBoundary.findings,
  ];
  return {
    schemaVersion: SCHEMA_VERSION,
    kind: "sytui-extraction-readiness-inventory",
    status: blockers.length === 0 ? "conditional" : "blocked",
    acceptance: false,
    hashing: "not-performed",
    packages: packages.map((packageInfo) => {
      const publicInfo = { ...packageInfo };
      Reflect.deleteProperty(publicInfo, "manifest");
      return publicInfo;
    }),
    dependencyClosure: dependency,
    publicExports: { findings: exports, packageCount: packages.length },
    consumers,
    independentOracle: oracle,
    sypiBoundary,
    criteria: criteria(dependency, exports, consumers, oracle, sypiBoundary),
    blockers,
    nextAction:
      blockers[0]?.remedy ??
      "supply independent packed-artifact and release evidence before acceptance",
  };
}

function markdownReport(inventory) {
  const passed = inventory.criteria.filter((criterion) => criterion.status === "passed").length;
  return [
    "# SyTUI extraction dry run",
    "",
    `- status: ${inventory.status}`,
    `- acceptance: ${inventory.acceptance}`,
    `- package count: ${inventory.packages.length}`,
    `- criteria passed: ${passed}/${inventory.criteria.length}`,
    `- hashing: ${inventory.hashing}`,
    "",
    "This is a deterministic inventory only. It does not extract, install, hash, or accept a release.",
    "",
    "## Criteria",
    "",
    ...inventory.criteria.map(
      (criterion) => `- ${criterion.id}: ${criterion.status} — ${criterion.evidence}`,
    ),
    "",
    "## Blockers",
    "",
    ...(inventory.blockers.length === 0
      ? ["- none"]
      : inventory.blockers.map((blocker) => `- ${blocker.code}`)),
    "",
  ].join("\n");
}

export function writeExtractionReports(outputDirectory, inventory) {
  mkdirSync(outputDirectory, { recursive: true });
  const reports = {
    "public-import-report.json": {
      schemaVersion: SCHEMA_VERSION,
      status: inventory.status,
      packages: inventory.publicExports,
      consumers: inventory.consumers.map((consumer) => ({
        directory: consumer.directory,
        publicImports: consumer.publicImports,
        privateImportFindings: consumer.privateImportFindings,
      })),
      independentOracle: inventory.independentOracle,
      sypiBoundary: inventory.sypiBoundary,
    },
    "packed-consumer-report.json": {
      schemaVersion: SCHEMA_VERSION,
      status: inventory.status,
      consumers: inventory.consumers,
      note: "No package manager or archive hashing is performed by this report.",
    },
    "criteria-checklist.json": {
      schemaVersion: SCHEMA_VERSION,
      status: inventory.status,
      acceptance: false,
      criteria: inventory.criteria,
    },
  };
  for (const [name, value] of Object.entries(reports)) {
    writeFileSync(join(outputDirectory, name), `${JSON.stringify(value, null, 2)}\n`);
  }
  writeFileSync(join(outputDirectory, "extraction-dry-run.md"), markdownReport(inventory));
  return Object.keys(reports).concat("extraction-dry-run.md");
}

function parseArguments(argv) {
  let outputDirectory = null;
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--output") {
      const value = argv[index + 1];
      if (value === undefined || value.length === 0 || value.startsWith("--"))
        throw new Error("--output requires a directory");
      outputDirectory = resolve(value);
      index += 1;
    } else throw new Error(`unknown option ${argument}`);
  }
  return { outputDirectory };
}

function main() {
  const options = parseArguments(process.argv.slice(2));
  const inventory = collectExtractionInventory();
  if (options.outputDirectory !== null) writeExtractionReports(options.outputDirectory, inventory);
  process.stdout.write(`${JSON.stringify(inventory, null, 2)}\n`);
  if (inventory.status !== "conditional") process.exitCode = 2;
}

if (import.meta.main) {
  try {
    main();
  } catch (error) {
    process.stderr.write(
      `sytui-extraction-readiness: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 1;
  }
}
