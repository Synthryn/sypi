#!/usr/bin/env node
// The one version every SyPi manifest carries (lockstep with SyTUI).
//
//   node scripts/version.mjs current                  print the root version
//   node scripts/version.mjs changelog <version>      move CHANGELOG.md's Unreleased notes to it
//   node scripts/version.mjs notes <version>          print that version's notes
//   node scripts/version.mjs set <version>            write it into every versioned manifest
//   node scripts/version.mjs check                    fail when any manifest differs from the root
//   node scripts/version.mjs next [--date YYYYMMDD]   print the nightly version after the latest v* tag
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/u;
// Production tags only: other shapes (old betas, nightlies) never decide the next version.
const PROD_TAG = /^v(\d+)\.(\d+)\.(\d+)(?:-alpha\.(\d+))?$/u;
const USAGE =
  "Usage: node scripts/version.mjs current | set <version> | changelog <version> | notes <version> | check | next [--date YYYYMMDD]";

/** The nightly version for `date`, given the repository's tags. */
export function nextVersion(tags, date) {
  if (!/^\d{8}$/u.test(date)) throw new Error(`--date must be YYYYMMDD, got ${date}`);
  const [last] = tags
    .map((tag) => PROD_TAG.exec(tag))
    .filter(Boolean)
    // A stable release (no alpha number) sorts above every alpha of the same core.
    .map((found) => found.slice(1).map((part) => (part === undefined ? Infinity : Number(part))))
    .toSorted((a, b) => b[0] - a[0] || b[1] - a[1] || b[2] - a[2] || (a[3] < b[3] ? 1 : -1));
  if (!last) return `0.1.0-alpha.0.next.${date}`;
  const [major, minor, patch, alpha] = last;
  return alpha === Infinity
    ? `${major}.${minor}.${patch + 1}-next.${date}`
    : `${major}.${minor}.${patch}-alpha.${alpha}.next.${date}`;
}

const read = (file) => readFileSync(file, "utf8");
const manifestDigest = (text) =>
  `sha256:${createHash("sha256")
    .update(JSON.stringify(JSON.parse(text)))
    .digest("hex")}`;

function folders(root, parent) {
  const directory = join(root, parent);
  if (!existsSync(directory)) return [];
  return readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => `${parent}/${entry.name}`)
    .toSorted();
}

/** Every file that records the version, as `[file, contents it must have at version]`. */
function planned(root, version) {
  const files = [];
  const manifests = [
    "package.json",
    ...["apps", "packages", "plugins"].flatMap((parent) =>
      folders(root, parent).map((folder) => `${folder}/package.json`),
    ),
  ];
  for (const file of manifests) {
    const path = join(root, file);
    if (!existsSync(path)) continue;
    const before = read(path);
    let after = before
      .replace(/^( {2}"version": )"[^"]*"/mu, `$1"${version}"`)
      // The SDK package and each plugin's build depend on exactly this host version.
      .replace(/("@synthryn\/sypi": )"\d[^"]*"/u, `$1"${version}"`)
      .replace(/synthryn-sypi-\d[^"/]*\.tgz/gu, `synthryn-sypi-${version}.tgz`);
    const plugin = /^plugins\/([^/]+)\//u.exec(file)?.[1];
    if (plugin)
      after = after.replace(
        new RegExp(`sypi-${plugin}-\\d[^" ]*\\.tgz`, "gu"),
        `sypi-${plugin}-${version}.tgz`,
      );
    if (!/^ {2}"version": /mu.test(before)) throw new Error(`${file} has no version field`);
    files.push({ file, before, after });
  }
  const pluginManifests = new Map();
  for (const folder of folders(root, "plugins")) {
    const file = `${folder}/sypi-plugin.json`;
    const path = join(root, file);
    if (!existsSync(path)) continue;
    const before = read(path);
    const after = before.replace(/("identity":\s*\{[^}]*?"version":\s*)"[^"]*"/u, `$1"${version}"`);
    if (JSON.parse(after).identity.version !== version)
      throw new Error(`${file} has no identity.version`);
    pluginManifests.set(folder.slice("plugins/".length), after);
    files.push({ file, before, after });
  }
  const file = "catalog/packages.json";
  const path = join(root, file);
  if (existsSync(path)) {
    const before = read(path);
    const catalog = JSON.parse(before);
    let changed = false;
    for (const entry of catalog.packages) {
      const manifest = pluginManifests.get(entry.id);
      if (manifest === undefined || entry.version === version) continue;
      changed = true;
      entry.version = version;
      entry.manifestSha256 = manifestDigest(manifest);
    }
    files.push({
      file,
      before,
      after: changed ? `${JSON.stringify(catalog, null, 2)}\n` : before,
    });
  }
  return files;
}

export function currentVersion(root) {
  return JSON.parse(read(join(root, "package.json"))).version;
}

/** Writes `version` everywhere and returns the files that changed. */
export function setVersion(root, version) {
  if (!VERSION.test(version)) throw new Error(`Not a version: ${version}`);
  const changed = planned(root, version).filter(({ before, after }) => before !== after);
  for (const { file, after } of changed) writeFileSync(join(root, file), after);
  return changed.map(({ file }) => file);
}

/** The files that differ from the root version. */
export function driftedFiles(root) {
  return planned(root, currentVersion(root))
    .filter(({ before, after }) => before !== after)
    .map(({ file }) => file);
}

// CHANGELOG.md is written by hand under "Unreleased"; a release gives that section its version.
const UNRELEASED = "## [Unreleased]\n";

/** The text under a version's heading, up to the next release. */
export function releaseNotes(changelog, version) {
  const start = changelog.indexOf(`\n## [${version}]`);
  const body = start === -1 ? "" : changelog.slice(changelog.indexOf("\n", start + 1));
  const end = body.indexOf("\n## [");
  const notes = (end === -1 ? body : body.slice(0, end)).trim();
  if (!notes) throw new Error(`CHANGELOG.md has no notes for ${version}`);
  return notes;
}

/** `changelog` with everything under "Unreleased" now under `version`, dated `date`. */
export function cutChangelog(changelog, version, date) {
  if (!VERSION.test(version)) throw new Error(`not a version: ${version}`);
  if (changelog.includes(`\n## [${version}]`)) throw new Error(`${version} is already there`);
  releaseNotes(changelog, "Unreleased");
  const link = `https://github.com/Synthryn/sypi/releases/tag/v${version}`;
  return changelog.replace(UNRELEASED, `${UNRELEASED}\n## [${version}](${link}) - ${date}\n`);
}

function main([command, ...args], root) {
  const changelog = join(root, "CHANGELOG.md");
  if (command === "notes" && args.length === 1)
    return console.log(releaseNotes(readFileSync(changelog, "utf8"), args[0]));
  if (command === "changelog" && args.length === 1) {
    const date = new Date().toISOString().slice(0, 10);
    writeFileSync(changelog, cutChangelog(readFileSync(changelog, "utf8"), args[0], date));
    return;
  }
  if (command === "current" && args.length === 0) return console.log(currentVersion(root));
  if (command === "set" && args.length === 1) {
    const changed = setVersion(root, args[0]);
    console.log(`${args[0]}: ${changed.length} file(s) changed`);
    return;
  }
  if (command === "check" && args.length === 0) {
    const drifted = driftedFiles(root);
    if (drifted.length === 0) return;
    throw new Error(
      `These differ from the root version ${currentVersion(root)}; run node scripts/version.mjs set ${currentVersion(root)}:\n  ${drifted.join("\n  ")}`,
    );
  }
  if (command === "next" && (args.length === 0 || (args.length === 2 && args[0] === "--date"))) {
    const tags = execFileSync("git", ["tag", "--list", "v*"], { cwd: root, encoding: "utf8" });
    const date = args[1] ?? new Date().toISOString().slice(0, 10).replaceAll("-", "");
    return console.log(nextVersion(tags.split("\n"), date));
  }
  throw new Error(USAGE);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv.slice(2), resolve(fileURLToPath(import.meta.url), "../.."));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
