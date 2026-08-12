#!/usr/bin/env node
/**
 * Run a set of `npm run <script>` children with bounded concurrency.
 *
 * Used by the gate to overlap independent phases (static checks, test
 * suites) that the sequential chain ran one after another. Semantics stay
 * the gate's: every script runs to completion, any failure fails the run,
 * and each child's output is line-prefixed with its script name so a
 * failing phase is attributable from the log.
 *
 * Usage: node scripts/run-parallel.mjs [--limit N] <script> [<script>...]
 *
 * With no --limit, all scripts start at once. Exit code is 1 when any
 * child fails, 0 otherwise.
 */
import { spawn } from "node:child_process";
import { availableParallelism } from "node:os";
import { createInterface } from "node:readline";

const args = process.argv.slice(2);

let limit = Infinity;
if (args[0] === "--limit") {
  limit = Number(args[1]);
  if (!Number.isInteger(limit) || limit < 1) {
    console.error(`run-parallel: invalid --limit ${args[1]}`);
    process.exit(2);
  }
  args.splice(0, 2);
}

if (args.length === 0) {
  console.error("run-parallel: no scripts given");
  process.exit(2);
}

// GitHub's standard Linux runner exposes two vCPUs. Keep the root and
// lightweight package lanes at one worker while the coding-agent lane gets
// both; without this, each independently configured Vitest process creates a
// full pool and the host spends its time scheduling rather than testing.
const TWO_CORE_CI_VITEST_WORKERS = new Map([
  ["test", 1],
  ["test:pkg:coding-agent", 2],
  ["test:pkg:ai", 1],
  ["test:pkg:tui", 1],
  ["test:pkg:agent", 1],
  ["test:pkg:storage", 1],
  ["test:optional-packages", 1],
]);

function ciVitestWorkerLimit(name) {
  const cores = availableParallelism();
  if (process.env["CI"] !== "true" || cores > 2) return undefined;
  const requested = TWO_CORE_CI_VITEST_WORKERS.get(name);
  return requested === undefined ? undefined : Math.min(requested, cores);
}

function runChild(name) {
  return new Promise((resolve) => {
    const started = performance.now();
    const prefix = `[${name}]`;
    const workerLimit = ciVitestWorkerLimit(name);
    const env =
      workerLimit === undefined
        ? process.env
        : { ...process.env, SYPI_VITEST_MAX_WORKERS: String(workerLimit) };
    if (workerLimit !== undefined) {
      console.log(`${prefix} vitest worker budget ${workerLimit}`);
    }
    // Windows resolves `npm` to npm.cmd, which Node refuses to spawn without a
    // shell (CVE-2024-27980 hardening); elsewhere the direct spawn stays.
    const child = spawn("npm", ["run", name], {
      stdio: ["inherit", "pipe", "pipe"],
      env,
      shell: process.platform === "win32",
    });
    let settled = false;
    const settle = (code) => {
      if (settled) return;
      settled = true;
      resolve({ name, code, seconds: (performance.now() - started) / 1000 });
    };
    for (const stream of [child.stdout, child.stderr]) {
      const lines = createInterface({ input: stream });
      lines.on("line", (line) => console.log(`${prefix} ${line}`));
    }
    // A failed spawn (npm missing from PATH, fd exhaustion) emits `error` and
    // never `close`; without settling here the phase would hang the gate.
    child.on("error", (error) => {
      console.error(`${prefix} spawn failed: ${error.message}`);
      settle(1);
    });
    // `code` is null for a signal-killed child; that is still a failure.
    child.on("close", (code) => settle(code ?? 1));
  });
}

const queue = [...args];
const active = new Set();
const results = [];

async function pump() {
  while (queue.length > 0) {
    const name = queue.shift();
    active.add(name);
    const result = await runChild(name);
    active.delete(name);
    results.push(result);
  }
}

const workers = [];
for (let i = 0; i < Math.min(limit, args.length); i++) workers.push(pump());
await Promise.all(workers);

const failed = results.filter((r) => r.code !== 0);
for (const r of results) {
  const outcome = r.code === 0 ? "ok" : `failed (exit ${r.code})`;
  console.log(`run-parallel: ${r.name} ${outcome} in ${r.seconds.toFixed(1)}s`);
}
if (failed.length > 0) {
  console.error(
    `run-parallel: ${failed.length} of ${results.length} phase(s) failed: ${failed.map((f) => f.name).join(", ")}`,
  );
  process.exit(1);
}
console.log(`run-parallel: all ${results.length} phase(s) passed`);
