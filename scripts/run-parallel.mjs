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
 * Usage: node scripts/run-parallel.mjs [--limit N] [--needs script=dependency[,dependency...]] <script> [<script>...]
 *
 * With no --limit, all scripts start at once except an all-SyTUI batch, which
 * uses up to eight workers (capped by the host's available parallelism). SyPi
 * batches retain their unbounded default. Exit code is 1 when any child fails,
 * 0 otherwise.
 */
import { spawn } from "node:child_process";
import { availableParallelism } from "node:os";
import { createInterface } from "node:readline";

const args = process.argv.slice(2);

const SYTUI_DEFAULT_LIMIT = 8;
const SYTUI_PACKAGE_TEST_WORKERS = 1;
let limit = Infinity;
if (args[0] === "--limit") {
  limit = Number(args[1]);
  if (!Number.isInteger(limit) || limit < 1) {
    console.error(`run-parallel: invalid --limit ${args[1]}`);
    process.exit(2);
  }
  args.splice(0, 2);
}

const needsByName = new Map();
while (args[0] === "--needs") {
  const definition = args[1];
  if (typeof definition !== "string") {
    console.error("run-parallel: --needs requires script=dependency[,dependency...]");
    process.exit(2);
  }
  const separator = definition.indexOf("=");
  const name = definition.slice(0, separator);
  const needs = definition
    .slice(separator + 1)
    .split(",")
    .filter((dependency) => dependency.length > 0);
  if (separator < 1 || needs.length === 0 || needsByName.has(name)) {
    console.error(`run-parallel: invalid --needs ${definition}`);
    process.exit(2);
  }
  needsByName.set(name, needs);
  args.splice(0, 2);
}

if (args.length === 0) {
  console.error("run-parallel: no scripts given");
  process.exit(2);
}

const isSyTuiBatch = args.every((name) => name.startsWith("sytui:"));
if (isSyTuiBatch && limit === Infinity) {
  limit = Math.min(SYTUI_DEFAULT_LIMIT, availableParallelism());
  console.log(`run-parallel: SyTUI batch concurrency limit ${limit}`);
}

const scriptNames = new Set(args);
for (const [name, needs] of needsByName) {
  if (!scriptNames.has(name)) {
    console.error(`run-parallel: --needs names unknown script ${name}`);
    process.exit(2);
  }
  for (const dependency of needs) {
    if (!scriptNames.has(dependency)) {
      console.error(`run-parallel: ${name} needs unknown script ${dependency}`);
      process.exit(2);
    }
  }
}

function dependencyCycle() {
  const visiting = new Set();
  const visited = new Set();
  const visit = (name, trail) => {
    if (visiting.has(name)) return [...trail, name];
    if (visited.has(name)) return undefined;
    visiting.add(name);
    for (const dependency of needsByName.get(name) ?? []) {
      const cycle = visit(dependency, [...trail, name]);
      if (cycle !== undefined) return cycle;
    }
    visiting.delete(name);
    visited.add(name);
    return undefined;
  };
  for (const name of args) {
    const cycle = visit(name, []);
    if (cycle !== undefined) return cycle;
  }
  return undefined;
}

const cycle = dependencyCycle();
if (cycle !== undefined) {
  console.error(`run-parallel: dependency cycle ${cycle.join(" -> ")}`);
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

function syTuiPackageTestWorkerLimit(name) {
  return name.startsWith("sytui:package:test:") ? SYTUI_PACKAGE_TEST_WORKERS : undefined;
}

function runChild(name) {
  return new Promise((resolve) => {
    const started = performance.now();
    const prefix = `[${name}]`;
    const workerLimit = ciVitestWorkerLimit(name);
    const syTuiWorkerLimit = syTuiPackageTestWorkerLimit(name);
    const env =
      syTuiWorkerLimit !== undefined
        ? { ...process.env, SYTUI_VITEST_MAX_WORKERS: String(syTuiWorkerLimit) }
        : workerLimit === undefined
          ? process.env
          : { ...process.env, SYPI_VITEST_MAX_WORKERS: String(workerLimit) };
    if (syTuiWorkerLimit !== undefined) {
      console.log(`${prefix} SyTUI Vitest worker budget ${syTuiWorkerLimit}`);
    }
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

const pending = new Set(args);
const active = new Set();
const results = [];

async function pump() {
  while (pending.size > 0) {
    const name = [...pending].find((candidate) => {
      const dependencies = needsByName.get(candidate) ?? [];
      return dependencies.every((dependency) =>
        results.some((result) => result.name === dependency),
      );
    });
    if (name === undefined) return;
    pending.delete(name);
    const dependencies = needsByName.get(name) ?? [];
    const failedDependencies = dependencies.filter(
      (dependency) => results.find((result) => result.name === dependency)?.code !== 0,
    );
    if (failedDependencies.length > 0) {
      results.push({ name, code: null, seconds: 0, skippedBy: failedDependencies });
      console.error(
        `run-parallel: ${name} skipped; dependency failed: ${failedDependencies.join(", ")}`,
      );
      continue;
    }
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
  const outcome = r.code === 0 ? "ok" : r.code === null ? "skipped" : `failed (exit ${r.code})`;
  console.log(`run-parallel: ${r.name} ${outcome} in ${r.seconds.toFixed(1)}s`);
}
if (failed.length > 0) {
  console.error(
    `run-parallel: ${failed.length} of ${results.length} phase(s) failed: ${failed.map((f) => f.name).join(", ")}`,
  );
  process.exit(1);
}
console.log(`run-parallel: all ${results.length} phase(s) passed`);
