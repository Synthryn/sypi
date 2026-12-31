#!/usr/bin/env node
// The measurement workloads and the packed-package consumer tests, once each, to show that they
// still run: no timing is judged. Run `pnpm run build` first; pass file names to run only those.
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const { version } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const archive = join(root, `.cache/package/synthryn-sypi-${version}.tgz`);
const sha = (path) => createHash("sha256").update(readFileSync(path)).digest("hex");
const archiveSha = sha(archive);
// Short: the workloads open Unix sockets below it.
const work = realpathSync(
  mkdtempSync(join(process.platform === "win32" ? tmpdir() : "/tmp", "sypi-wl-")),
);
const npm = join(dirname(dirname(process.execPath)), "lib/node_modules/npm/bin/npm-cli.js");
const workload = (name, env) => [`tests/unit/bench/${name}.test.mjs`, env];
let failed = 0;
try {
  // Apart from the reports: the workloads refuse a report inside their temporary directory.
  const temporary = join(work, "t");
  mkdirSync(temporary);
  const prefix = join(work, "installed");
  execFileSync(
    process.execPath,
    [npm, "install", "--ignore-scripts", "--no-audit", "--no-fund", "--prefix", prefix, archive],
    { stdio: "inherit" },
  );
  const packedRoot = join(prefix, "node_modules/@synthryn/sypi");

  const inputs = join(work, "inputs.json");
  const compiled = readdirSync(join(packedRoot, "dist"), { recursive: true })
    .filter((path) => path.endsWith(".js"))
    .map((path) => join(packedRoot, "dist", path));
  writeFileSync(
    inputs,
    JSON.stringify(Object.fromEntries(compiled.map((path) => [path, sha(path)]))),
  );

  const helper = join(work, "helper");
  execFileSync(
    process.execPath,
    [
      join(root, "node_modules/typescript/bin/tsc"),
      "bench/measurement.ts",
      "--ignoreConfig",
      "--outDir",
      helper,
      "--module",
      "nodenext",
      "--target",
      "es2023",
      "--types",
      "node",
      "--skipLibCheck",
    ],
    { cwd: root, stdio: "inherit" },
  );
  const helperScript = join(helper, "measurement.mjs");
  renameSync(join(helper, "measurement.js"), helperScript);
  const helperManifest = join(helper, "manifest.json");
  writeFileSync(
    helperManifest,
    JSON.stringify({
      sourceSha256: sha(join(root, "bench/measurement.ts")),
      qualificationEvidence: "compiled from this checkout by scripts/run-workloads.mjs",
      javascriptPath: helperScript,
      javascriptSha256: sha(helperScript),
    }),
  );
  const costs = join(work, "costs");
  const output = join(work, "startup");
  mkdirSync(costs);
  mkdirSync(output);

  const manifest = (prefixName) => ({
    SYPI_PACKED_ROOT: packedRoot,
    [`${prefixName}_INPUTS`]: inputs,
    [`${prefixName}_INPUTS_SHA256`]: sha(inputs),
    [`${prefixName}_REPORT`]: join(work, `${prefixName}.json`),
  });
  const packed = { SYPI_PACKED_PACKAGE: archive, npm_execpath: npm };
  const current = { SYPI_CURRENT_ARCHIVE: archive, SYPI_CURRENT_ARCHIVE_SHA256: archiveSha };
  const runs = [
    workload("context-workload", manifest("SYPI_CONTEXT")),
    workload("history-reopen-workload", manifest("SYPI_HISTORY")),
    workload("tool-output-workload", manifest("SYPI_TOOL_OUTPUT")),
    workload("task-cost-workload", {
      SYPI_PACKED_ROOT: packedRoot,
      SYPI_TASK_COST_DIRECTORY: costs,
      SYPI_TASK_COST_HELPER_MANIFEST: helperManifest,
    }),
    workload("startup", {
      SYPI_PACKED_PACKAGE: archive,
      SYPI_PACKED_PACKAGE_SHA256: archiveSha,
      SYPI_BENCH_OUTPUT_DIR: output,
    }),
    ["tests/consumer/build-package.test.mjs", packed],
    ["tests/consumer/missing-native-asset.test.mjs", current],
    ["tests/consumer/client-signals.native-test.mjs", {}],
    ["tests/consumer/path-paste.native-test.mjs", {}],
    ["tests/consumer/client-terminal.native-test.mjs", {}],
    ["tests/consumer/long-copy.native-test.mjs", {}],
    ["tests/consumer/client-import.bootstrap-test.mjs", {}],
    ["tests/consumer/stopped-context.native-test.mjs", {}],
    ["tests/consumer/rust-peer.test.mjs", {}],
  ];
  // private-forward-reopen needs an independently kept older archive and stays a local check.
  const only = process.argv.slice(2);
  for (const [file, env] of runs) {
    if (only.length > 0 && !only.some((name) => file.includes(name))) continue;
    console.log(`\n== ${file}`);
    const result = spawnSync(
      process.execPath,
      ["--experimental-strip-types", "--test", "--test-concurrency=1", file],
      {
        cwd: root,
        stdio: "inherit",
        env: { ...process.env, NODE_OPTIONS: "", TMPDIR: temporary, ...env },
        timeout: 900_000,
      },
    );
    if (result.status !== 0) {
      failed += 1;
      console.error(`run-workloads: ${file} failed (exit ${result.status ?? result.signal})`);
    }
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}
process.exit(failed > 0 ? 1 : 0);
