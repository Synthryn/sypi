#!/usr/bin/env node
// Local full unit run: every Vitest file under the source roots on one machine, no selection.
//
//   node scripts/test-unit.mjs [VITEST ARGS...]
//
// This is local evidence; CI keeps its literal selections through scripts/test.mjs. Two machine
// facts are handled here rather than left to the caller:
//  - private runtime sockets must fit the platform path limit (103 bytes on macOS), so TMPDIR is
//    the canonical short `/tmp` (on macOS `/private/tmp`), not the per-user `/var/folders/...`;
//  - the private state store rejects symlinked ancestors, so TMPDIR must already be canonical.
// Official catalog archives (`node scripts/catalog.mjs`) are an input of the optional-workflow
// tests; a missing one stops the run with the command that builds it.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const catalog = JSON.parse(readFileSync(join(root, "catalog/packages.json"), "utf8"));
const missing = catalog.packages
  .map((entry) => `.cache/catalog/sypi-${entry.id}-${entry.version}.tgz`)
  .filter((path) => !existsSync(join(root, path)));
if (missing.length > 0) {
  console.error(
    `test-unit: missing ${missing.join(", ")}\n` +
      "Install each plugin's dependencies (pnpm --dir plugins/<id> install --ignore-workspace --ignore-scripts --lockfile=false) " +
      "after `pnpm run build`, then run `node scripts/catalog.mjs`.",
  );
  process.exit(2);
}
// The plugin tests install the package-local archive next to each plugin, not the catalog copy.
const unpacked = catalog.packages
  .map((entry) => `plugins/${entry.id}/sypi-${entry.id}-${entry.version}.tgz`)
  .filter((path) => !existsSync(join(root, path)));
if (unpacked.length > 0) {
  console.error(
    `test-unit: missing ${unpacked.join(", ")}\n` +
      "Run `pnpm --dir plugins/<id> run pack` for each (the catalog build leaves dist/ in place).",
  );
  process.exit(2);
}

// These update suites retain real process/effect leases for up to 10 s. Competing transforms
// and plugin spawns can exhaust those leases before the draining assertions observe the run.
// Keep the real timing contract and isolate the suites instead of extending their deadlines.
const serialFiles = [
  "packages/runtime/src/service/plugin-update.test.ts",
  "packages/runtime/src/service/plugin-permissions.test.ts",
];
const args = process.argv.slice(2);
const lanes = args.length
  ? [{ workers: process.env["SYPI_UNIT_WORKERS"] ?? "6", selection: args }]
  : [
      {
        workers: process.env["SYPI_UNIT_WORKERS"] ?? "6",
        selection: [
          ...serialFiles.flatMap((path) => ["--exclude", path]),
          "packages",
          "apps",
          "test",
          "tests",
          "plugins",
          "bench",
        ],
      },
      { workers: "1", selection: serialFiles },
    ];
let status = 0;
for (const lane of lanes) {
  const result = spawnSync(
    process.execPath,
    [
      join(root, "node_modules/vitest/vitest.mjs"),
      "run",
      "--config",
      "vitest.base.ts",
      "--exclude",
      "**/node_modules/**",
      "--exclude",
      ".cache/**",
      "--exclude",
      "dist/**",
      // node:test files share the `.test.` name; they run through their own lanes.
      "--exclude",
      "**/*.mjs",
      "--testTimeout",
      "30000",
      "--hookTimeout",
      "30000",
      "--maxWorkers",
      lane.workers,
      ...lane.selection,
    ],
    {
      cwd: root,
      stdio: "inherit",
      env: {
        ...process.env,
        ...(process.platform === "win32" ? {} : { TMPDIR: realpathSync("/tmp") }),
      },
    },
  );
  if (result.status !== 0) status = result.status ?? 1;
}
process.exit(status);
