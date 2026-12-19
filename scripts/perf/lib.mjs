// Shared helpers for the perf scenarios: statistics, process sampling, scratch directories.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const CLIENT = join(ROOT, "dist", "apps", "sypi", "src", "main.js");
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function percentile(values, p) {
  const sorted = values.toSorted((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))];
}
export const median = (values) => percentile(values, 50);

/**
 * A private SyPi home (onboarding done, the one-time first-launch intro already played: it is a
 * 1.6 s ceremony over the first frame, not what every later start costs) and state directory; the
 * runtime refuses symlinked paths.
 */
export function scratch(label) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), `sypi-perf-${label}-`)));
  const home = join(base, "home");
  const state = join(base, "state");
  const workspace = join(base, "workspace");
  for (const dir of [join(home, "config"), state, workspace])
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(
    join(home, "config", "settings.toml"),
    "[onboarding]\ndone = true\n[launch]\nplayed = true\n[extensions]\nupgradeNoticeDone = true\n",
  );
  return {
    base,
    home,
    state,
    workspace,
    remove: () => rmSync(base, { recursive: true, force: true }),
  };
}

const cpuSeconds = (text) =>
  text.split(":").reduce((total, part) => total * 60 + Number.parseFloat(part), 0);

/** Every process of the client: the PTY child plus runtimes started for `state`. */
export function sample(pid, state) {
  const out = execFileSync("ps", ["-axo", "pid=,rss=,cputime=,command="], { encoding: "utf8" });
  const rows = out
    .split("\n")
    .map((line) => /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/u.exec(line))
    .filter(Boolean)
    .map(([, id, rss, cpu, command]) => ({
      pid: Number(id),
      rss: Number(rss),
      cpu: cpuSeconds(cpu),
      command,
    }))
    .filter((row) => row.pid === pid || (state !== undefined && row.command.includes(state)));
  return {
    rssMb: rows.reduce((total, row) => total + row.rss, 0) / 1024,
    cpuSeconds: rows.reduce((total, row) => total + row.cpu, 0),
  };
}

const running = (state) => {
  try {
    return execFileSync("pgrep", ["-f", state], { encoding: "utf8" })
      .trim()
      .split("\n")
      .filter(Boolean);
  } catch {
    return [];
  }
};

/** Stops every runtime started for `state` (SIGTERM, then SIGKILL) and fails if one survives. */
export async function stopRuntimes(state) {
  for (const signal of ["-TERM", "-KILL"]) {
    if (running(state).length === 0) return;
    try {
      execFileSync("pkill", [signal, "-f", state]);
    } catch {
      // already gone
    }
    for (let i = 0; i < 30 && running(state).length > 0; i++) await sleep(100);
  }
  if (running(state).length > 0) throw new Error(`runtime for ${state} is still running`);
}

/** Groups output chunks into bursts: chunks closer than `gapMs` belong to one frame write. */
export function bursts(chunks, gapMs = 4) {
  const out = [];
  for (const chunk of chunks) {
    const last = out.at(-1);
    if (last !== undefined && chunk.t - last.end <= gapMs) last.end = chunk.t;
    else out.push({ start: chunk.t, end: chunk.t });
  }
  return out;
}
