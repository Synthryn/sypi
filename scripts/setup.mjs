#!/usr/bin/env node

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  constants as fsConstants,
  closeSync,
  fchmodSync,
  existsSync,
  fstatSync,
  lstatSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Each pin is one qualified SyTUI archive set: the exact source commit and the digest of the
// manifest that lists every archive hash. The legacy set serves the retired client until its
// deletion; the single-package set serves apps/sypi.
export const PINS = [
  {
    revision: "ede88d3de1f5995e142fdbc54bcb124ee4b2a627",
    manifestSha256: "ffd03ca2381b72b06d93e8856145d9699c96ec3525f7e1190fbdae31cbebdac7",
    packages: new Set([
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
    ]),
  },
  {
    // sytui-0.0.0.tgz sha256 cfcad96223e290611558f3ad28366de09d40fb41dd0aa8b40ee8041d1aa6ea56
    revision: "36ffca6e5d8d772bdfca3be8cd1cd40efe255b9f",
    manifestSha256: "378ca577e87c45719393275b69dd193e2f2fcd65bc87d3b562747dfb44423e6b",
    packages: new Set(["sytui"]),
  },
];
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function fail(message) {
  throw new Error(message);
}

function isSetupMain() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

function readSetupSnapshot(path, encoding) {
  const fd = openSync(path, fsConstants.O_RDONLY | fsConstants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) fail(`refusing non-regular setup input: ${path}`);
    return { bytes: readFileSync(fd, encoding), mode: stat.mode };
  } finally {
    closeSync(fd);
  }
}

export function readSetupInput(path, encoding) {
  return readSetupSnapshot(path, encoding).bytes;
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

function bundleArgument(argv) {
  // `pnpm run setup -- <args>` forwards the separator itself.
  const args = argv[0] === "--" ? argv.slice(1) : argv;
  if (args.length !== 2 || args[0] !== "--sytui-bundle") {
    fail("usage: pnpm run setup -- --sytui-bundle <qualified-archive-directory>");
  }
  return resolve(args[1]);
}

function verifyBundle(bundle) {
  const manifestPath = join(bundle, "manifest.json");
  const manifestBytes = readSetupInput(manifestPath);
  const pin = PINS.find((candidate) => candidate.manifestSha256 === sha256(manifestBytes));
  if (!pin) fail("manifest.json SHA-256 does not match any pin");
  const { manifestSha256, revision, packages } = pin;
  if (
    readSetupInput(`${manifestPath}.sha256`, "utf8").trim() !== `${manifestSha256}  manifest.json`
  ) {
    fail("manifest.json.sha256 does not match pin");
  }

  const manifest = JSON.parse(manifestBytes.toString("utf8"));
  if (manifest.schemaVersion !== "0.1" || manifest.sourceRevision !== revision) {
    fail("SyTUI manifest source revision or schema does not match pin");
  }
  if (!Array.isArray(manifest.packages) || manifest.packages.length !== packages.size) {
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
    const bytes = readSetupInput(archivePath);
    if (bytes.byteLength !== entry.bytes || sha256(bytes) !== entry.sha256) {
      fail(`SyTUI archive does not match manifest: ${entry.archive}`);
    }
    // Metadata must come from the hashed snapshot, not a second open of the mutable source.
    const packageJson = execFileSync("tar", ["-xzOf", "-", "package/package.json"], {
      input: bytes,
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
  for (const name of packages) {
    if (!seen.has(name)) fail(`required SyTUI package missing from manifest: ${name}`);
  }
  if (seen.size !== packages.size) {
    fail("SyTUI archive set does not match the qualified input bundle");
  }
  return { manifest, pin };
}

export function materialize(bundle, manifest, pin = PINS[0]) {
  const target = join(ROOT, ".cache", "sytui", pin.revision, "packages");
  mkdirSync(target, { recursive: true });
  for (const entry of manifest.packages) {
    if (!pin.packages.has(entry.name)) continue;
    const source = join(bundle, entry.archive);
    const destination = join(target, entry.archive.slice("packages/".length));
    if (existsSync(destination)) {
      if (!lstatSync(destination).isFile()) fail(`refusing to overwrite non-file: ${destination}`);
      const existing = readSetupInput(destination);
      if (existing.byteLength !== entry.bytes || sha256(existing) !== entry.sha256) {
        fail(`refusing to overwrite a different prepared archive: ${destination}`);
      }
      continue;
    }
    const snapshot = readSetupSnapshot(source);
    if (snapshot.bytes.byteLength !== entry.bytes || sha256(snapshot.bytes) !== entry.sha256) {
      fail(`SyTUI archive does not match manifest: ${entry.archive}`);
    }
    const staging = mkdtempSync(join(target, ".prepare-"));
    const temporary = join(staging, "archive");
    try {
      const fd = openSync(temporary, "wx", snapshot.mode);
      try {
        writeFileSync(fd, snapshot.bytes);
        fchmodSync(fd, snapshot.mode);
      } finally {
        closeSync(fd);
      }
      linkSync(temporary, destination);
    } finally {
      rmSync(staging, { recursive: true, force: true });
    }
  }
  return target;
}

if (isSetupMain()) {
  try {
    checkRuntime();
    const bundle = bundleArgument(process.argv.slice(2));
    const { manifest, pin } = verifyBundle(bundle);
    const target = materialize(bundle, manifest, pin);
    console.log(
      `setup: verified SyTUI ${pin.revision}; prepared ${pin.packages.size} pinned archives`,
    );
    console.log(`setup: ${resolve(target)}`);
  } catch (error) {
    console.error(`setup: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
