#!/usr/bin/env node
// Dry-run release candidates for the first-party optional packages, plus the core-closure gate.
//
//   node scripts/plugin-release.mjs --dry-run [--package <id>]   (needs `node scripts/catalog.mjs` first)
//   node scripts/plugin-release.mjs --check-closure              (needs `pnpm run build` first)
//
// There is deliberately no publish mode: publication needs the owner's explicit authorization
// and a final license/provenance review.
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildReleaseBundle,
  coreClosureViolations,
} from "../packages/runtime/src/plugins/release.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const catalog = JSON.parse(readFileSync(join(root, "catalog/packages.json"), "utf8"));
const rootPackage = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const fail = (message, code = 1) => {
  process.stderr.write(`${message}\n`);
  process.exit(code);
};

if (args.length === 1 && args[0] === "--check-closure") {
  const dist = join(root, "dist");
  let builtFiles;
  try {
    builtFiles = readdirSync(dist, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name).slice(root.length + 1));
  } catch {
    fail("No dist/ found; run `pnpm run build` first.", 2);
  }
  const problems = coreClosureViolations({
    rootPackage,
    pluginIds: catalog.packages.map((entry) => entry.id),
    builtFiles,
  });
  if (problems.length > 0) fail(`Core artifact closure violated:\n${problems.join("\n")}`);
  process.stdout.write(
    `core closure ok (${builtFiles.length} files, no optional package content)\n`,
  );
} else if (
  args[0] === "--dry-run" &&
  (args.length === 1 || (args[1] === "--package" && args.length === 3))
) {
  const selected = args[2];
  const entries = catalog.packages.filter(
    (entry) => selected === undefined || entry.id === selected,
  );
  if (entries.length === 0) fail(`Unknown catalog package: ${selected}`, 2);
  const output = join(root, ".cache/plugin-release");
  for (const entry of entries) {
    const archivePath = join(root, ".cache/catalog", `sypi-${entry.id}-${entry.version}.tgz`);
    let bundle;
    try {
      bundle = buildReleaseBundle({
        archivePath,
        entry,
        readme: readFileSync(join(root, "plugins", entry.id, "README.md"), "utf8"),
        sdkVersion: rootPackage.version,
      });
    } catch (error) {
      fail(
        `${entry.id}: ${error.message}\nRun \`node scripts/catalog.mjs --package ${entry.id}\` first.`,
      );
    }
    const directory = join(output, bundle.directory);
    rmSync(directory, { recursive: true, force: true });
    mkdirSync(directory, { recursive: true });
    for (const [name, content] of Object.entries(bundle.files))
      writeFileSync(join(directory, name), content);
    writeFileSync(
      join(directory, `sypi-${entry.id}-${entry.version}.tgz`),
      readFileSync(archivePath),
    );
    process.stdout.write(
      `${entry.id}@${entry.version}: dry-run bundle in ${directory} (not published)\n`,
    );
  }
} else {
  fail(
    "Usage: node scripts/plugin-release.mjs --dry-run [--package <id>] | --check-closure\nPublishing is not available: it requires explicit owner authorization.",
    2,
  );
}
