import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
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
 * Onboarding and the first-launch intro are marked done: the 1.6 s intro is not what later starts
 * cost. `realpath` because the runtime refuses symlinked paths.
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
function processes(pid, state) {
  const out = execFileSync("ps", ["-axo", "pid=,rss=,cputime=,command="], { encoding: "utf8" });
  return out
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
}

export function sample(pid, state) {
  const rows = processes(pid, state);
  return {
    rssMb: rows.reduce((total, row) => total + row.rss, 0) / 1024,
    cpuSeconds: rows.reduce((total, row) => total + row.cpu, 0),
  };
}

/**
 * What the client's processes hold, swapped-out pages included: resident size alone falls to a
 * third within seconds of idling on macOS, because the system takes the pages away.
 */
export function heldMb(pid, state) {
  const kilobytes = processes(pid, state).map((row) => {
    if (process.platform === "darwin") {
      const text = execFileSync("footprint", ["-f", "bytes", "-p", String(row.pid)], {
        encoding: "utf8",
      });
      return Number(/Footprint: (\d+) B/u.exec(text)?.[1]) / 1024;
    }
    const text = readFileSync(`/proc/${row.pid}/smaps_rollup`, "utf8");
    return ["Pss", "SwapPss"].reduce(
      (total, name) => total + Number(new RegExp(`^${name}:\\s+(\\d+) kB`, "mu").exec(text)?.[1]),
      0,
    );
  });
  return kilobytes.reduce((total, value) => total + value, 0) / 1024;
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
