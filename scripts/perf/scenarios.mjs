// The PTY scenarios: each starts the built client in a real PTY and returns the measured numbers.
import { startPty } from "./pty.mjs";
import { bursts, CLIENT, percentile, ROOT, sample, scratch, sleep, stopRuntimes } from "./lib.mjs";

export const COMPOSER = "Message SyPi";
/** The axes of the run: `layout` is the real `ui.mode` setting, `term` is `kitty` (graphics) or `cells` (a silent legacy PTY). */
export const context = { layout: "full", term: "kitty", cols: 160, rows: 45 };
const NODE = process.execPath;
// What the launcher (the `bin` shebang and `pnpm run start`) passes to node.
const NODE_FLAGS = [
  "--no-memory-reducer",
  "--max-semi-space-size=1",
  ...(process.env.PERF_NODE_FLAGS?.split(" ").filter(Boolean) ?? []),
];

export function launch(dirs, extra = [], env = {}) {
  const args = [
    "--state-directory",
    dirs.state,
    "--workspace",
    dirs.workspace,
    "--set",
    `ui.mode=${context.layout}`,
    ...extra,
  ];
  return startPty([NODE, ...NODE_FLAGS, CLIENT, ...args], {
    cwd: ROOT,
    cols: context.cols,
    rows: context.rows,
    silent: context.term === "cells",
    // A scratch home must not leave credentials in the OS keychain after it is deleted.
    env: { SYPI_HOME: dirs.home, SYPI_CREDENTIAL_STORE: "file", ...env },
  });
}

/** Types one key per call and returns when its (unique, wide) character is drawn. */
let keyIndex = 0;
export async function echo(pty) {
  const char = String.fromCodePoint(0x4e00 + (keyIndex++ % 5000));
  const sentAt = Date.now();
  pty.send(char);
  const chunk = await pty.waitFor((text) => text.includes(char), {
    after: sentAt,
    timeoutMs: 5000,
  });
  return chunk.t - sentAt;
}

export async function echoes(pty, count, spacingMs) {
  const times = [];
  for (let i = 0; i < count; i++) {
    times.push(await echo(pty));
    await sleep(spacingMs);
    if (i % 20 === 19) {
      pty.send("\x7f".repeat(20)); // keeps the draft inside one line
      await sleep(300);
    }
  }
  return times;
}

/** Spawn to the composer painted, against the real runtime; `warm` reuses a runtime and home that already ran. */
async function start(dirs) {
  const spawned = Date.now();
  const pty = launch(dirs);
  const chunk = await pty.waitFor((text) => text.includes(COMPOSER), { timeoutMs: 30000 });
  const ms = chunk.t - spawned;
  await pty.stop();
  return ms;
}

export async function coldStart() {
  const dirs = scratch("cold");
  try {
    return { coldStartMs: await start(dirs) };
  } finally {
    await stopRuntimes(dirs.state);
    dirs.remove();
  }
}

export async function warmStart() {
  const dirs = scratch("warm");
  try {
    await start(dirs); // primes the runtime, the module caches and the home
    return { warmStartMs: await start(dirs) };
  } finally {
    await stopRuntimes(dirs.state);
    dirs.remove();
  }
}

/** Idle typing and CPU, on the real runtime: the composer is up and nothing is happening. */
export async function idle() {
  const dirs = scratch("idle");
  try {
    const pty = launch(dirs);
    await pty.waitFor((text) => text.includes(COMPOSER), { timeoutMs: 30000 });
    await sleep(2500);
    const times = await echoes(pty, 60, 40);
    // The runtime keeps V8's memory reducer (the client does not): after typing stops it runs its
    // full collections once (~0.1 s of CPU, within ~10 s; a loaded machine delays it). That is a
    // one-off, not idle load, so the window opens after it.
    await sleep(18000);
    const window = 10000;
    const before = sample(pty.pid, dirs.state);
    await sleep(window);
    const after = sample(pty.pid, dirs.state);
    await pty.stop();
    return {
      echoIdleP50Ms: percentile(times, 50),
      echoIdleP95Ms: percentile(times, 95),
      idleCpuPercent: ((after.cpuSeconds - before.cpuSeconds) / (window / 1000)) * 100,
    };
  } finally {
    await stopRuntimes(dirs.state);
    dirs.remove();
  }
}

/** Typing while 100 words per second stream in, and how many frames the stream paints per second. */
export async function streaming() {
  const dirs = scratch("stream");
  const pty = launch(dirs, ["--fixture", "stream"]);
  try {
    await pty.waitFor((text) => text.includes("Stream a long answer"), { timeoutMs: 30000 });
    await pty.waitFor((text) => text.includes("quick"), { timeoutMs: 30000 });
    await sleep(1000);
    const from = Date.now();
    await sleep(4000);
    const frames = bursts(pty.chunks.filter((chunk) => chunk.t >= from && chunk.t < from + 4000));
    let busiest = 0;
    for (const frame of frames) {
      busiest = Math.max(
        busiest,
        frames.filter((other) => other.start >= frame.start && other.start < frame.start + 1000)
          .length,
      );
    }
    const times = await echoes(pty, 40, 50);
    return { echoStreamP95Ms: percentile(times, 95), streamFramesPerSecond: busiest };
  } finally {
    await pty.stop();
    dirs.remove();
  }
}

/** A 10,000-message session: time to the tail painted, scroll frame times, memory. */
export async function tenThousand() {
  const dirs = scratch("history");
  const spawned = Date.now();
  const pty = launch(dirs, ["--fixture", "history"]);
  try {
    const tail = await pty.waitFor((text) => text.includes("Answer 9999"), { timeoutMs: 30000 });
    const openMs = tail.t - spawned;
    await sleep(3000);
    const times = [];
    for (let i = 0; i < 40; i++) {
      const sentAt = Date.now();
      pty.send("\x1b[<64;60;18M");
      const first = await pty.waitFor(() => true, { after: sentAt, timeoutMs: 5000 });
      let last = first.t;
      for (;;) {
        await sleep(8);
        const newest = pty.chunks.at(-1).t;
        if (newest === last) break;
        last = newest;
      }
      times.push(last - sentAt - 8);
      await sleep(60);
    }
    await sleep(1000);
    return {
      openTenKMs: openMs,
      scrollP95Ms: percentile(times, 95),
      rss10kMb: sample(pty.pid, undefined).rssMb,
    };
  } finally {
    await pty.stop();
    dirs.remove();
  }
}

/** A changed setting on disk to the new text drawn (detection, reload and repaint together). */
export async function hotReload() {
  const dirs = scratch("reload");
  const pty = launch(dirs, ["--fixture", "answer"]);
  try {
    await pty.waitFor((text) => text.includes(COMPOSER), { timeoutMs: 30000 });
    await sleep(2000);
    const { writeFileSync } = await import("node:fs");
    const writtenAt = Date.now();
    writeFileSync(
      `${dirs.home}/config/settings.toml`,
      '[onboarding]\ndone = true\n[extensions]\nupgradeNoticeDone = true\n[labels]\ncomposerPlaceholder = "QXQXQXQXQXQXQX"\n',
    );
    const chunk = await pty.waitFor((text) => text.includes("QXQX"), {
      after: writtenAt,
      timeoutMs: 10000,
    });
    return { hotReloadPaintMs: chunk.t - writtenAt };
  } finally {
    await pty.stop();
    dirs.remove();
  }
}
