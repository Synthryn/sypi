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

function runChild(name) {
  return new Promise((resolve) => {
    const child = spawn("npm", ["run", name], { stdio: ["inherit", "pipe", "pipe"] });
    const prefix = `[${name}]`;
    for (const stream of [child.stdout, child.stderr]) {
      const lines = createInterface({ input: stream });
      lines.on("line", (line) => console.log(`${prefix} ${line}`));
    }
    child.on("close", (code) => resolve({ name, code }));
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
  console.log(`run-parallel: ${r.name} ${r.code === 0 ? "ok" : `failed (exit ${r.code})`}`);
}
if (failed.length > 0) {
  console.error(
    `run-parallel: ${failed.length} of ${results.length} phase(s) failed: ${failed.map((f) => f.name).join(", ")}`,
  );
  process.exit(1);
}
console.log(`run-parallel: all ${results.length} phase(s) passed`);
