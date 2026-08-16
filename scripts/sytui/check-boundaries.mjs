#!/usr/bin/env node

import { readFileSync, readdirSync } from "node:fs";
import { join, relative, resolve } from "node:path";

const root = resolve(import.meta.dirname, "../..");
const packageRoot = join(root, "packages");
const allowedPackages = new Set([
  "sytui-spec",
  "sytui-core",
  "sytui-controllers",
  "sytui-jsx",
  "sytui-primitives",
  "sytui-ui",
  "sytui-host-node",
  "sytui-testing",
  "sytui-extension-sdk",
  "sytui-extension-host",
]);
const allowedDependencies = new Map([
  ["sytui-spec", new Set()],
  ["sytui-core", new Set(["@sytui/spec"])],
  ["sytui-controllers", new Set(["@sytui/spec", "@sytui/core"])],
  ["sytui-jsx", new Set(["@sytui/spec", "@sytui/core", "@sytui/controllers"])],
  ["sytui-primitives", new Set(["@sytui/spec", "@sytui/core", "@sytui/controllers", "@sytui/jsx"])],
  [
    "sytui-ui",
    new Set([
      "@sytui/spec",
      "@sytui/core",
      "@sytui/controllers",
      "@sytui/jsx",
      "@sytui/primitives",
    ]),
  ],
  ["sytui-host-node", new Set(["@sytui/spec", "@sytui/core"])],
  ["sytui-testing", new Set(["@sytui/spec", "@sytui/core"])],
  ["sytui-extension-sdk", new Set(["@sytui/spec", "@sytui/core"])],
  ["sytui-extension-host", new Set(["@sytui/spec", "@sytui/core", "@sytui/extension-sdk"])],
]);
const findings = [];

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

for (const packageName of allowedPackages) {
  const directory = join(packageRoot, packageName);
  const manifestPath = join(directory, "package.json");
  const manifest = readJson(manifestPath);
  if (manifest === null) continue;
  if (manifest.name !== `@sytui/${packageName.slice("sytui-".length)}`) {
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
  for (const dependency of Object.keys(dependencies)) {
    if (dependency.startsWith("@sytui/") && !allowed.has(dependency)) {
      add(
        manifestPath,
        1,
        "SYTUI-EDGE",
        `${packageName} imports forbidden sibling ${dependency}`,
        "point dependencies inward through the declared package graph",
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
    lines.forEach((line, index) => {
      const lineNumber = index + 1;
      const checks = [
        [
          /\bany\b/,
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
          /new (?:Array|Map|Set)\s*\(/,
          "SYTUI-UNBOUNDED",
          "unbounded collection construction needs a declared limit",
          "use a bounded structure or prove the limit",
        ],
        [
          /\\u001b|\\x1b|\\033/,
          "SYTUI-ANSI",
          "raw terminal bytes may not cross the semantic layer",
          "move encoding to the host encoder",
        ],
      ];
      for (const [pattern, rule, message, remedy] of checks) {
        if (pattern.test(line)) add(file, lineNumber, rule, message, remedy);
      }
      if (/\bcatch\s*\{\s*\}/.test(line))
        add(
          file,
          lineNumber,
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
