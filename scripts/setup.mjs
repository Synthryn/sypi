#!/usr/bin/env node

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  constants as fsConstants,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const MANIFEST_SHA256 = "8163e6379ab9a2c14aef1e894dd1cf817336e1ecc45e598a2faa070cde3efce7";
const SOURCE_REVISION = "7cc63271d301b6f2e0171661a64d0dde66f83f97";
const MATERIALIZED = new Set([
  "sytui",
  "@sytui/controllers",
  "@sytui/core",
  "@sytui/extension-host",
  "@sytui/extension-sdk",
  "@sytui/host-node",
  "@sytui/jsx",
  "@sytui/react",
  "@sytui/spec",
  "@sytui/testing",
  "@sytui/ui",
]);
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function fail(message) {
  throw new Error(message);
}

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function archiveName(name, version) {
  const packageName = name === "sytui" ? name : `sytui-${name.slice("@sytui/".length)}`;
  return `packages/${packageName}-${version}.tgz`;
}

function checkRuntime() {
  const [major, minor, patch] = process.versions.node.split(".").map(Number);
  if (major !== 22 || minor < 23 || (minor === 23 && patch < 2)) {
    fail(`Node.js >=22.23.2 <23 required; found ${process.versions.node}`);
  }
  if (process.versions.sqlite !== "3.51.3") {
    fail(`SQLite 3.51.3 required; found ${process.versions.sqlite ?? "unavailable"}`);
  }
}

function bundleArgument(args) {
  if (args.length !== 2 || args[0] !== "--sytui-bundle") {
    fail("usage: npm run setup -- --sytui-bundle <qualified-archive-directory>");
  }
  return resolve(args[1]);
}

function verifyBundle(bundle) {
  const manifestPath = join(bundle, "manifest.json");
  const manifestBytes = readFileSync(manifestPath);
  if (sha256(manifestBytes) !== MANIFEST_SHA256) fail("manifest.json SHA-256 does not match pin");
  if (
    readFileSync(`${manifestPath}.sha256`, "utf8").trim() !== `${MANIFEST_SHA256}  manifest.json`
  ) {
    fail("manifest.json.sha256 does not match pin");
  }

  const manifest = JSON.parse(manifestBytes.toString("utf8"));
  if (manifest.schemaVersion !== "0.1" || manifest.sourceRevision !== SOURCE_REVISION) {
    fail("SyTUI manifest source revision or schema does not match pin");
  }
  if (!Array.isArray(manifest.packages) || manifest.packages.length !== 12) {
    fail("SyTUI manifest package set does not match pin");
  }

  const seen = new Set();
  for (const entry of manifest.packages) {
    const expectedArchive = archiveName(entry.name, entry.version);
    if (seen.has(entry.name) || entry.archive !== expectedArchive) {
      fail(`unexpected or duplicate SyTUI archive entry: ${entry.name}`);
    }
    seen.add(entry.name);

    const archivePath = join(bundle, entry.archive);
    const bytes = readFileSync(archivePath);
    if (bytes.byteLength !== entry.bytes || sha256(bytes) !== entry.sha256) {
      fail(`SyTUI archive does not match manifest: ${entry.archive}`);
    }
    const packageJson = execFileSync("tar", ["-xOf", archivePath, "package/package.json"], {
      encoding: "utf8",
      maxBuffer: 1_048_576,
    });
    if (sha256(packageJson) !== entry.packageJsonSha256) {
      fail(`SyTUI package metadata does not match manifest: ${entry.archive}`);
    }
    const metadata = JSON.parse(packageJson);
    if (metadata.name !== entry.name || metadata.version !== entry.version) {
      fail(`SyTUI package identity does not match manifest: ${entry.archive}`);
    }
  }
  for (const name of MATERIALIZED) {
    if (!seen.has(name)) fail(`required SyTUI package missing from manifest: ${name}`);
  }
  if (seen.size !== MATERIALIZED.size + 1 || !seen.has("@sytui/primitives")) {
    fail("SyTUI archive set does not match the qualified input bundle");
  }
  return manifest;
}

function materialize(bundle, manifest) {
  const target = join(ROOT, ".cache", "sytui", SOURCE_REVISION, "packages");
  mkdirSync(target, { recursive: true });
  for (const entry of manifest.packages) {
    if (!MATERIALIZED.has(entry.name)) continue;
    const source = join(bundle, entry.archive);
    const destination = join(target, entry.archive.slice("packages/".length));
    if (existsSync(destination)) {
      if (!lstatSync(destination).isFile()) fail(`refusing to overwrite non-file: ${destination}`);
      const existing = readFileSync(destination);
      if (existing.byteLength !== entry.bytes || sha256(existing) !== entry.sha256) {
        fail(`refusing to overwrite a different prepared archive: ${destination}`);
      }
      continue;
    }
    copyFileSync(source, destination, fsConstants.COPYFILE_EXCL);
  }
  return target;
}

try {
  checkRuntime();
  const bundle = bundleArgument(process.argv.slice(2));
  const manifest = verifyBundle(bundle);
  const target = materialize(bundle, manifest);
  console.log(
    `setup: verified SyTUI ${SOURCE_REVISION}; prepared ${MATERIALIZED.size} pinned archives`,
  );
  console.log(`setup: ${resolve(target)}`);
} catch (error) {
  console.error(`setup: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
