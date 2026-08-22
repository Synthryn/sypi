#!/usr/bin/env node

import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { inspectBoundarySyntax } from "./check-boundary-syntax.mjs";

const root = resolve(import.meta.dirname, "../..");
const packageRoot = join(root, "packages");
export const PACKAGE_GRAPH = Object.freeze({
  sytui: ["@sytui/controllers", "@sytui/core", "@sytui/host-node", "@sytui/jsx", "@sytui/ui"],
  "sytui-controllers": ["@sytui/core", "@sytui/spec"],
  "sytui-core": ["@sytui/spec"],
  "sytui-extension-host": ["@sytui/core", "@sytui/extension-sdk", "@sytui/spec"],
  "sytui-extension-sdk": ["@sytui/core", "@sytui/spec"],
  "sytui-host-node": ["@sytui/core", "@sytui/spec"],
  "sytui-jsx": ["@sytui/controllers", "@sytui/core", "@sytui/spec"],
  "sytui-primitives": ["@sytui/controllers", "@sytui/core", "@sytui/jsx", "@sytui/spec"],
  "sytui-react": ["@sytui/core", "@sytui/jsx", "@sytui/spec", "@sytui/vue"],
  "sytui-solid": ["@sytui/core", "@sytui/jsx", "@sytui/spec", "@sytui/vue"],
  "sytui-spec": [],
  "sytui-testing": ["@sytui/controllers", "@sytui/core", "@sytui/jsx", "@sytui/spec"],
  "sytui-ui": [
    "@sytui/controllers",
    "@sytui/core",
    "@sytui/jsx",
    "@sytui/primitives",
    "@sytui/spec",
  ],
  "sytui-vue": ["@sytui/core", "@sytui/jsx", "@sytui/spec"],
});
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

function add(file, line, rule, message, remedy) {
  findings.push({ file: relative(root, file), line, rule, message, remedy });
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
  /\b(?:export|from|import|require)\s*(?:\(\s*)?["'](@sytui\/[a-z0-9-]+)(?:\/[^"']*)?["']/gu;

function checkImports(directory, manifest) {
  const declared = new Set([
    ...Object.keys(manifest.dependencies ?? {}),
    ...Object.keys(manifest.devDependencies ?? {}),
    ...Object.keys(manifest.peerDependencies ?? {}),
  ]);
  for (const sourceRoot of ["src", "test", "scripts"]) {
    for (const file of walk(join(directory, sourceRoot))) {
      const source = readFileSync(file, "utf8");
      for (const match of source.matchAll(SIBLING_IMPORT)) {
        const dependency = match[1];
        if (dependency === manifest.name) continue;
        if (!declared.has(dependency)) {
          add(
            file,
            source.slice(0, match.index).split("\n").length,
            "SYTUI-IMPORT",
            `imports ${dependency} without a declared package dependency`,
            "declare the exact 0.0.0 sibling edge in dependencies, devDependencies, or peerDependencies",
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
