#!/usr/bin/env node
/**
 * Prime the ambient npm cache for the offline packed-artifact replay.
 *
 * test/binary-smoke.test.ts packs the release workspaces and installs the
 * archives with `npm install --offline`, resolving every registry dependency
 * from the cache alone. `npm ci` caches only the lockfile's tarballs — never
 * the registry packuments offline resolution reads — so on a fresh cache
 * (a CI runner, a new machine) that replay fails with ENOTCACHED. This
 * script performs the same install once with the network allowed: npm then
 * caches every packument and tarball the offline replay will ask for.
 *
 * Network use stays confined to this setup script (a workflow step beside
 * `npm ci`); the tests themselves remain offline and hermetic.
 *
 * Usage: node scripts/prime-offline-cache.mjs
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const npm = process.platform === "win32" ? "npm.cmd" : "npm";

// The exact workspaces test/binary-smoke.test.ts packNpmArtifact packs; keep
// the two lists in step.
const WORKSPACES = ["ai", "agent", "tui", "storage/sqlite-node", "coding-agent"];

function pack(packageDir, destination) {
  const report = JSON.parse(
    execFileSync(npm, ["pack", "--json", "--ignore-scripts", "--pack-destination", destination], {
      cwd: packageDir,
      encoding: "utf8",
      timeout: 120_000,
    }),
  );
  if (!Array.isArray(report) || report.length !== 1 || typeof report[0]?.filename !== "string") {
    throw new Error(`prime-offline-cache: npm pack did not report one artifact for ${packageDir}`);
  }
  return join(destination, report[0].filename);
}

const staging = mkdtempSync(join(tmpdir(), "sypi-prime-offline-cache-"));
try {
  const archives = WORKSPACES.map((name) => pack(join(ROOT, "packages", name), staging));
  const installRoot = join(staging, "install");
  mkdirSync(installRoot);
  writeFileSync(join(installRoot, "package.json"), '{"private":true}\n', "utf8");
  execFileSync(
    npm,
    ["install", "--ignore-scripts", "--no-audit", "--no-fund", "--package-lock=false", ...archives],
    { cwd: installRoot, stdio: "inherit", timeout: 300_000 },
  );
  console.log(`prime-offline-cache: cached the offline closure of ${WORKSPACES.length} workspaces`);
} finally {
  rmSync(staging, { recursive: true, force: true });
}
