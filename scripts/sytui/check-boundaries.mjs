#!/usr/bin/env node

import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { inspectBoundarySyntax } from "./check-boundary-syntax.mjs";

const root = resolve(import.meta.dirname, "../..");
const packageRoot = join(root, "packages");
const boundaryGraph = JSON.parse(
  readFileSync(join(import.meta.dirname, "check-boundaries-graph.json"), "utf8"),
);
const qualityRuntimeGraph = JSON.parse(
  readFileSync(join(import.meta.dirname, "check-quality-graph.json"), "utf8"),
).runtime;
export const PACKAGE_GRAPH = Object.freeze(
  Object.fromEntries(
    Object.entries(boundaryGraph).map(([packageName, dependencies]) => [
      packageName,
      Object.freeze([...new Set([...dependencies, ...(qualityRuntimeGraph[packageName] ?? [])])]),
    ]),
  ),
);
const allowedPackages = new Set(Object.keys(PACKAGE_GRAPH));
const allowedDependencies = new Map(
  Object.entries(PACKAGE_GRAPH).map(([packageName, dependencies]) => [
    packageName,
    new Set(dependencies),
  ]),
);
const findings = [];

export function canonicalPackageName(packageDirectory) {
  return packageDirectory === "sytui"
    ? "sytui"
    : `@sytui/${packageDirectory.slice("sytui-".length)}`;
}

export function discoverPackageDirectories(directory = packageRoot) {
  return readdirSync(directory, { withFileTypes: true })
    .filter(
      (entry) => entry.isDirectory() && (entry.name === "sytui" || entry.name.startsWith("sytui-")),
    )
    .map((entry) => entry.name)
    .toSorted();
}

function add(file, line, rule, message, remedy, target = findings) {
  target.push({ file: relative(root, file), line, rule, message, remedy });
}
function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    add(
      file,
      1,
      "SYTUI-MANIFEST",
      error instanceof Error ? error.message : String(error),
      "repair the package manifest JSON",
    );
    return null;
  }
}
function walk(directory) {
  if (!existsSync(directory)) return [];
  const entries = readdirSync(directory, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    if (entry.name === "node_modules" || entry.name === "dist") continue;
    const file = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...walk(file));
    else files.push(file);
  }
  return files;
}
const SIBLING_IMPORT =
  /\b(?:export|from|import|require)\s*(?:\(\s*)?["']((?:@sytui\/[a-z0-9-]+|sytui))(?:\/[^"']*)?["']/gu;
const SELF_IMPORT_SMOKE_TESTS = new Set([
  join("test", "public-import.test.mjs"),
  join("test", "packed-import.test.mjs"),
  join("test", "starter-import.test.mjs"),
  join("scripts", "pack-check.mjs"),
]);
const STARTER_TEMPLATE_FILE = join("src", "starter.ts");
const STARTER_TEMPLATE_IMPORT_LINES = new Set([
  'import type { AppSource, RenderContext, UIElement } from "sytui";',
  'return `import { runApp } from "sytui";',
]);

function isGeneratedStarterImport(directory, file, source, index, dependency) {
  if (dependency !== "sytui" || relative(directory, file) !== STARTER_TEMPLATE_FILE) return false;
  const lineStart = source.lastIndexOf("\n", index) + 1;
  const lineEnd = source.indexOf("\n", index);
  const line = source.slice(lineStart, lineEnd === -1 ? source.length : lineEnd).trim();
  return STARTER_TEMPLATE_IMPORT_LINES.has(line);
}

export function checkImports(directory, manifest, target = findings) {
  const declared = new Set([
    ...Object.keys(manifest.dependencies ?? {}),
    ...Object.keys(manifest.devDependencies ?? {}),
    ...Object.keys(manifest.peerDependencies ?? {}),
  ]);
  for (const sourceRoot of ["src", "test", "scripts"]) {
    for (const file of walk(join(directory, sourceRoot))) {
      const source = readFileSync(file, "utf8");
      const smokeTest = SELF_IMPORT_SMOKE_TESTS.has(relative(directory, file));
      for (const match of source.matchAll(SIBLING_IMPORT)) {
        const dependency = match[1];
        if (dependency === manifest.name) {
          if (
            !smokeTest &&
            !isGeneratedStarterImport(directory, file, source, match.index, dependency)
          )
            add(
              file,
              source.slice(0, match.index).split("\n").length,
              "SYTUI-SELF-IMPORT",
              "same-package imports are reserved for compiled public-import smoke tests",
              "move the import to test/public-import.test.mjs or test/packed-import.test.mjs",
              target,
            );
          continue;
        }
        if (!declared.has(dependency)) {
          add(
            file,
            source.slice(0, match.index).split("\n").length,
            "SYTUI-IMPORT",
            `imports ${dependency} without a declared package dependency`,
            "declare the exact 0.0.0 sibling edge in dependencies, devDependencies, or peerDependencies",
            target,
          );
        }
      }
    }
  }
}

const discoveredPackages = discoverPackageDirectories();
const expectedPackages = [...allowedPackages].toSorted();
for (const packageName of discoveredPackages) {
  if (!allowedPackages.has(packageName)) {
    add(
      join(packageRoot, packageName),
      1,
      "SYTUI-DISCOVERY",
      "SyTUI package is not present in the closed package graph",
      "add the package and its dependency edges to every SyTUI inventory",
    );
  }
}
for (const packageName of expectedPackages) {
  if (!discoveredPackages.includes(packageName)) {
    add(
      packageRoot,
      1,
      "SYTUI-DISCOVERY",
      `${packageName} is missing from the workspace package directories`,
      "restore the package directory before running the standalone gate",
    );
  }
  const directory = join(packageRoot, packageName);
  const manifestPath = join(directory, "package.json");
  const manifest = readJson(manifestPath);
  if (manifest === null) continue;
  if (manifest.name !== canonicalPackageName(packageName)) {
    add(
      manifestPath,
      1,
      "SYTUI-NAME",
      "package name does not match its directory",
      "use the canonical @sytui package name",
    );
  }
  if (manifest.version !== "0.0.0") {
    add(
      manifestPath,
      1,
      "SYTUI-VERSION",
      "incubator packages must remain 0.0.0",
      "keep the package private-version policy",
    );
  }
  const dependencies = {
    ...manifest.dependencies,
    ...manifest.devDependencies,
    ...manifest.peerDependencies,
  };
  const allowed = allowedDependencies.get(packageName) ?? new Set();
  checkImports(directory, manifest);
  for (const [dependency, version] of Object.entries(dependencies)) {
    if (dependency.startsWith("@sytui/") && !allowed.has(dependency)) {
      add(
        manifestPath,
        1,
        "SYTUI-EDGE",
        `${packageName} imports forbidden sibling ${dependency}`,
        "point dependencies inward through the declared package graph",
      );
    }
    if (dependency.startsWith("@sytui/") && version !== "0.0.0") {
      add(
        manifestPath,
        1,
        "SYTUI-EDGE-VERSION",
        `${packageName} pins ${dependency} to ${String(version)} instead of 0.0.0`,
        "keep every internal package edge lockstep-pinned until extraction",
      );
    }
  }
  if (!manifest.exports?.["."] || !manifest.exports?.["./package.json"]) {
    add(
      manifestPath,
      1,
      "SYTUI-EXPORT",
      "public and package metadata exports are incomplete",
      "declare explicit public exports",
    );
  }
  for (const file of walk(join(directory, "src"))) {
    const source = readFileSync(file, "utf8");
    const lines = source.split("\n");
    const { anyLines, untypedCollectionLines } = inspectBoundarySyntax(source, file);
    const ansiAllowed = relative(root, file) === "packages/sytui-host-node/src/stdio.ts";
    lines.forEach((line, index) => {
      const checks = [
        [
          { test: (_line, lineIndex) => anyLines.has(lineIndex + 1) },
          "SYTUI-ANY",
          "explicit any is forbidden",
          "narrow the value or define a discriminated boundary type",
        ],
        [
          /@ts-(?:ignore|nocheck)/,
          "SYTUI-SUPPRESSION",
          "broad TypeScript suppression is forbidden",
          "fix the type or document a minimal expect-error at the boundary",
        ],
        [
          /eslint-disable|oxlint-disable/,
          "SYTUI-SUPPRESSION",
          "inline lint weakening is forbidden",
          "fix the finding or escalate a documented contract exception",
        ],
        [
          /\bconsole\./,
          "SYTUI-CONSOLE",
          "direct console output is forbidden",
          "use the injected diagnostic sink",
        ],
        [
          { test: (_line, lineIndex) => untypedCollectionLines.has(lineIndex + 1) },
          "SYTUI-UNBOUNDED",
          "collection construction needs an explicit element type",
          "declare the collection element type before constructing it",
        ],
        [
          /\\u001b|\\x1b|\\033/,
          "SYTUI-ANSI",
          "raw terminal bytes may not cross the semantic layer",
          "move encoding to the host encoder",
        ],
      ];
      for (const [pattern, rule, message, remedy] of checks) {
        if (rule === "SYTUI-ANSI" && ansiAllowed) continue;
        if (pattern.test(line, index)) add(file, index + 1, rule, message, remedy);
      }
      if (/\bcatch\s*\{\s*\}/.test(line))
        add(
          file,
          index + 1,
          "SYTUI-CATCH",
          "empty catch is forbidden",
          "return a typed failure or rethrow at the owning boundary",
        );
    });
  }
}

findings.sort((left, right) =>
  `${left.file}:${left.line}:${left.rule}`.localeCompare(
    `${right.file}:${right.line}:${right.rule}`,
  ),
);
if (findings.length > 0) {
  for (const finding of findings) {
    console.error(
      `${finding.file}:${finding.line} ${finding.rule}: ${finding.message}; ${finding.remedy}`,
    );
  }
  process.exitCode = 1;
} else {
  console.log(`sytui-boundaries: ${allowedPackages.size} package boundaries checked`);
}
