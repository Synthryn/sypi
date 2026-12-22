import { spawn } from "node:child_process";
import { join } from "node:path";
import { bursts, percentile, ROOT, sample, scratch, sleep, stopRuntimes } from "./lib.mjs";
import { stripped } from "./pty.mjs";
import { launch } from "./scenarios.mjs";

const QUIET_MS = 60;

/** Sends `keys`; returns first-output and settled (last burst of the reaction) delays and checks `marker` was drawn. */
export async function react(pty, keys, marker) {
  const sentAt = Date.now();
  pty.send(keys);
  const first = await pty
    .waitFor(() => true, { after: sentAt, timeoutMs: 8000 })
    .catch((error) => {
      throw new Error(`no output after ${JSON.stringify(keys)}: ${error.message}`);
    });
  const drawn = () =>
    marker === undefined ||
    stripped(
      pty.chunks
        .filter((chunk) => chunk.t >= sentAt)
        .map((chunk) => chunk.text)
        .join(""),
    ).includes(marker);
  let last = first.t;
  for (;;) {
    await sleep(QUIET_MS / 2);
    const newest = pty.chunks.at(-1).t;
    if (newest !== last) last = newest;
    else if (Date.now() - newest >= QUIET_MS && drawn()) break;
    if (Date.now() - sentAt > 8000)
      throw new Error(`"${marker}" not drawn after ${JSON.stringify(keys)}`);
  }
  return { firstMs: first.t - sentAt, settledMs: last - sentAt };
}

/** The client is up when its output has gone quiet after the first frame. */
export async function ready(pty, marker) {
  await pty.waitFor((text) => (marker ? text.includes(marker) : true), { timeoutMs: 30000 });
  let seen = -1;
  while (seen !== pty.chunks.length) {
    seen = pty.chunks.length;
    await sleep(700);
  }
}

/** Waits until client and runtime use under 3% CPU for two seconds in a row (fixtures keep populating after the first frame). */
export async function calm(pty, dirs, limitMs = 60000) {
  const until = Date.now() + limitMs;
  let quiet = 0;
  let last = sample(pty.pid, dirs.state).cpuSeconds;
  while (quiet < 2 && Date.now() < until) {
    await sleep(1000);
    const now = sample(pty.pid, dirs.state).cpuSeconds;
    quiet = now - last < 0.03 ? quiet + 1 : 0;
    last = now;
  }
}

const MOCKUP_RUNTIME = join(ROOT, "tests", "fixtures", "mockup-runtime.ts");

/** Starts the seeded mockup runtime for `dirs`; `stopRuntimes` ends it. */
function startMockupRuntime(dirs) {
  const child = spawn(
    process.execPath,
    ["--max-semi-space-size=1", MOCKUP_RUNTIME, dirs.state, dirs.workspace],
    {
      env: { ...process.env, SYPI_HOME: dirs.home, SYPI_CREDENTIAL_STORE: "file" },
      stdio: ["ignore", "pipe", "inherit"],
    },
  );
  return new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code) => reject(new Error(`mockup runtime exited ${code}`)));
    child.stdout.once("data", resolve);
  });
}

/** A `session` whose client attaches to the mockup runtime, started first. */
export const mockupSession = (body) => session([], body, startMockupRuntime);

export async function session(extra, body, prepare) {
  const dirs = scratch("surf");
  let pty;
  try {
    await prepare?.(dirs);
    pty = launch(dirs, extra);
    await ready(pty);
    await calm(pty, dirs);
    return await body(pty, dirs);
  } finally {
    await pty?.stop();
    await stopRuntimes(dirs.state);
    dirs.remove();
  }
}

export const spread = (name, values) => ({
  [`${name}P50Ms`]: percentile(values, 50),
  [`${name}P95Ms`]: percentile(values, 95),
  [`${name}MaxMs`]: Math.max(...values),
});

export async function resources(pty, dirs, body) {
  const before = sample(pty.pid, dirs.state);
  const start = Date.now();
  const result = await body();
  const after = sample(pty.pid, dirs.state);
  const seconds = (Date.now() - start) / 1000;
  return {
    result,
    cpuPercent: ((after.cpuSeconds - before.cpuSeconds) / seconds) * 100,
    rssMb: after.rssMb,
  };
}

/**
 * Auto-repeat. A press is answered by the end of the first output burst that starts after it.
 * `drainMs` is how long output kept coming after the last press, which grows with a backlog.
 * A press that changes nothing (the list's end) draws nothing and is not counted.
 */
export async function hold(pty, key, count, hz = 30) {
  const gap = 1000 / hz;
  const from = Date.now();
  const sent = [];
  for (let i = 0; i < count; i++) {
    await sleep(Math.max(0, from + i * gap - Date.now()));
    sent.push(Date.now());
    pty.send(key);
  }
  let last = pty.chunks.at(-1)?.t ?? 0;
  for (;;) {
    await sleep(100);
    const newest = pty.chunks.at(-1)?.t ?? 0;
    if (newest === last && Date.now() - newest > 200) break;
    last = newest;
    if (Date.now() - from > 20000 + count * gap) break;
  }
  const frames = bursts(pty.chunks.filter((chunk) => chunk.t >= from));
  const latencies = [];
  for (const at of sent) {
    const frame = frames.find((candidate) => candidate.start >= at);
    if (frame !== undefined) latencies.push(frame.end - at);
  }
  return {
    latencies,
    drainMs: Math.max(0, (frames.at(-1)?.end ?? from) - sent.at(-1)),
    frames: frames.length,
  };
}
