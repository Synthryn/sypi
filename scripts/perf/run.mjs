#!/usr/bin/env node
// `pnpm run perf [--out file.json] [--runs 3] [--only name,name] [--layouts a,b] [--terms a,b]`
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { loadavg, cpus } from "node:os";
import { dirname, resolve } from "node:path";
import { BUDGETS, INFO } from "./budgets.mjs";
import { CLIENT, median, ROOT } from "./lib.mjs";
import * as interactions from "./interactions.mjs";
import * as scenarios from "./scenarios.mjs";
import { startBytes } from "./start-bytes.mjs";
import * as surfaces from "./surfaces.mjs";

const args = process.argv.slice(2).filter((arg) => arg !== "--");
const flag = (name, fallback) => {
  const at = args.indexOf(name);
  return at < 0 ? fallback : (args[at + 1] ?? fallback);
};
const out = flag("--out", undefined);
const runs = Number(flag("--runs", "3"));
const only = flag("--only", undefined)?.split(",");
const layouts = flag("--layouts", "full").split(",");
const terms = flag("--terms", "kitty").split(",");
if (!existsSync(CLIENT)) throw new Error("the client is not built: run `pnpm run build` first");

const inproc = async () =>
  JSON.parse(
    execFileSync(process.execPath, [`${ROOT}/scripts/perf/inproc.mjs`], { encoding: "utf8" }),
  );
const all = {
  startScript: async () => ({ startScriptKb: startBytes(dirname(CLIENT)) / 1024 }),
  coldStart: scenarios.coldStart,
  warmStart: scenarios.warmStart,
  idle: scenarios.idle,
  streaming: scenarios.streaming,
  tenThousand: scenarios.tenThousand,
  hotReload: scenarios.hotReload,
  ...surfaces,
  ...interactions,
  inproc,
};
const chosen = Object.entries(all).filter(([name]) => only === undefined || only.includes(name));

// `inproc` has no layout or terminal; every other scenario runs once per layout x terminal, and a
// metric is keyed `name@layout/term` (plain `name` when only the default axes run).
const plain =
  layouts.length === 1 && terms.length === 1 && layouts[0] === "full" && terms[0] === "kitty";
const samples = {};
const failures = [];
const load = [];
for (let run = 1; run <= runs; run++) {
  for (const [name, scenario] of chosen) {
    for (const [layout, term] of name === "inproc"
      ? [["", ""]]
      : layouts.flatMap((l) => terms.map((t) => [l, t]))) {
      Object.assign(scenarios.context, { layout, term });
      process.stderr.write(`perf: run ${run}/${runs} ${name} ${layout}/${term}\n`);
      load.push(loadavg()[0]);
      // A scenario that cannot finish (the client crashed, a surface never drew) is a finding, not the end of the run.
      const result = await scenario().catch((error) => {
        failures.push(`${name} ${layout}/${term}: ${String(error.message).slice(0, 160)}`);
        return {};
      });
      for (const [metric, value] of Object.entries(result))
        (samples[layout === "" || plain ? metric : `${metric}@${layout}/${term}`] ??= []).push(
          value,
        );
    }
  }
}

const known = [...BUDGETS, ...INFO];
const rows = Object.keys(samples).map((key) => {
  const [metric, axes] = key.split("@");
  const row = known.find((candidate) => candidate.metric === metric) ?? {
    metric,
    label: metric,
    unit: metric.endsWith("CpuPercent") ? "%" : metric.endsWith("RssMb") ? "MB" : "ms",
  };
  const value = median(samples[key]);
  return {
    ...row,
    label: axes === undefined ? row.label : `${row.label} [${axes}]`,
    axes,
    value,
    runs: samples[key],
    pass: row.limit === undefined ? undefined : value <= row.limit,
  };
});
const fmt = (n) => (n >= 100 ? n.toFixed(0) : n.toFixed(1));
const width = Math.max(...rows.map((row) => row.label.length));
console.log(`\n${"budget".padEnd(width)}  ${"median".padStart(9)}  ${"limit".padStart(9)}  result`);
for (const row of rows) {
  const verdict = row.pass === undefined ? "info" : row.pass ? "pass" : "MISS";
  const limit = row.limit === undefined ? "" : `<= ${row.limit}`;
  console.log(
    `${row.label.padEnd(width)}  ${`${fmt(row.value)} ${row.unit}`.padStart(9)}  ${limit.padStart(9)}  ${verdict}`,
  );
}
const machine = {
  loadAverage: loadavg().map((n) => Number(n.toFixed(2))),
  loadDuringRuns: load.map((n) => Number(n.toFixed(2))),
  cores: cpus().length,
  node: process.version,
  platform: `${process.platform}-${process.arch}`,
};
console.log(
  `\nload average ${machine.loadAverage.join(" ")} on ${machine.cores} cores; median of ${runs} run(s)`,
);
for (const failure of failures) console.log(`FAILED ${failure}`);
if (out !== undefined) {
  mkdirSync(dirname(resolve(out)), { recursive: true });
  writeFileSync(
    resolve(out),
    `${JSON.stringify({ machine, runs, failures, results: rows }, null, 2)}\n`,
  );
}
process.exitCode = failures.length > 0 || rows.some((row) => row.pass === false) ? 1 : 0;
