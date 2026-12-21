// What a user feels past the first frame: held-key list scrolling, live setting changes, a 10,000
// message conversation under the hands, and CPU and memory while idle, scrolling and streaming.
import { percentile, sleep } from "./lib.mjs";
import { hold, react, resources, session, spread } from "./drive.mjs";
import { context, echo } from "./scenarios.mjs";

const MOCKUP = ["--fixture-provider", "--fixture-scenario", "mockup"];
const DOWN = "\x1b[B";
const UP = "\x1b[A";
const LEFT = "\x1b[D";
const RIGHT = "\x1b[C";
const TAB = "\t";
const ENTER = "\r";
const ESC = "\x1b";
const WHEEL_UP = "\x1b[<64;60;18M";
const IDLE_SECONDS = Number(process.env.PERF_IDLE_SECONDS ?? 30);
const PALETTE = { full: "Type a command", zen: "Command palette", minimal: "Help and first steps" };
const SETTINGS = { full: "Search settings", zen: "Settings", minimal: "Search settings" };

/** Opens a list surface, holds Down then Up at 30 keys/s and reports per-press latency, backlog and CPU. */
async function scroll(pty, dirs, name, open, marker, presses = 24) {
  if (open !== "") await react(pty, open, marker);
  await sleep(600);
  const { result, cpuPercent } = await resources(pty, dirs, async () => {
    const down = await hold(pty, DOWN, presses);
    const up = await hold(pty, UP, presses);
    return {
      latencies: [...down.latencies, ...up.latencies],
      drainMs: Math.max(down.drainMs, up.drainMs),
    };
  });
  await react(pty, ESC);
  await sleep(300);
  return {
    ...spread(name, result.latencies),
    [`${name}DrainMs`]: result.drainMs,
    [`${name}CpuPercent`]: cpuPercent,
  };
}

/** Settings, model picker, sessions, hotkeys sheet and palette scrolled with held keys. */
export async function heldKeys() {
  return session(MOCKUP, async (pty, dirs) => {
    const out = {};
    Object.assign(
      out,
      await scroll(pty, dirs, "heldSettings", "\x13", SETTINGS[context.layout], 40),
    );
    Object.assign(
      out, // The mockup lists six sessions: more presses land past the end, draw nothing and would be
      // timed against the next unrelated frame (a background-job notice).
      await scroll(pty, dirs, "heldSessions", "\x0f", "Search sessions", 5),
    );
    Object.assign(out, await scroll(pty, dirs, "heldPalette", "\x0b", PALETTE[context.layout], 40));
    await react(pty, "/model");
    // The picker lists models after a runtime query: the time to the list, then held keys over it.
    const asked = Date.now();
    pty.send(ENTER);
    out.modelListMs =
      (
        await pty.waitFor((text) => text.includes("Search models"), {
          after: asked,
          timeoutMs: 30000,
        })
      ).t - asked;
    await sleep(600);
    Object.assign(out, await scroll(pty, dirs, "heldModel", "", undefined));
    pty.send("\x15");
    await sleep(300);
    // `?` in an empty composer opens the shortcut sheet.
    Object.assign(out, await scroll(pty, dirs, "heldHotkeys", "?", "Search keys"));
    return out;
  });
}

/** Settings whose preview updates live: a toggle, a dropdown and a number edit, key to first and settled frame. */
export async function settingsChange() {
  return session(MOCKUP, async (pty) => {
    await react(pty, "\x13", SETTINGS[context.layout]);
    await react(pty, DOWN); // the first settings page: a number row, then a toggle
    // Number edit: Enter opens the field, digits echo, Enter commits.
    await react(pty, ENTER);
    pty.send("\x7f".repeat(8));
    await sleep(300);
    const digits = [];
    for (const digit of "2500") digits.push((await react(pty, digit)).settledMs);
    const commit = (await react(pty, ENTER)).settledMs;
    await react(pty, DOWN);
    const toggle = { first: [], settled: [] };
    for (let i = 0; i < 12; i++) {
      const one = await react(pty, i % 2 === 0 ? RIGHT : LEFT);
      toggle.first.push(one.firstMs);
      toggle.settled.push(one.settledMs);
    }
    // The Model page opens on a dropdown: Enter opens it, Down moves, Enter selects.
    await react(pty, TAB);
    const select = [];
    for (let i = 0; i < 6; i++) {
      await react(pty, ENTER);
      await react(pty, DOWN);
      select.push((await react(pty, ENTER)).settledMs);
    }
    return {
      ...spread("settingsToggle", toggle.settled),
      settingsToggleFirstP95Ms: percentile(toggle.first, 95),
      ...spread("settingsNumberKey", digits),
      settingsNumberCommitMs: commit,
      ...spread("settingsSelect", select),
    };
  });
}

/** Wheel-scrolls 100 events at 30/s over a conversation; the same on `history` (10,000 messages). */
async function wheel(pty, dirs, name) {
  const { result, cpuPercent, rssMb } = await resources(pty, dirs, () => hold(pty, WHEEL_UP, 100));
  return {
    ...spread(name, result.latencies),
    [`${name}DrainMs`]: result.drainMs,
    [`${name}CpuPercent`]: cpuPercent,
    [`${name}RssMb`]: rssMb,
  };
}

/** A 10,000 message conversation: held wheel scrolling, typing at the bottom, open settings over it. */
export async function longConversation() {
  return session(["--fixture", "history"], async (pty, dirs) => {
    await pty.waitFor((text) => text.includes("Answer 9999"), { timeoutMs: 30000 });
    const out = await wheel(pty, dirs, "wheel10k");
    pty.send("\x1b[F"); // back to the newest message
    await sleep(800);
    const echoes = [];
    for (let i = 0; i < 40; i++) {
      echoes.push(await echo(pty));
      await sleep(40);
    }
    pty.send("\x7f".repeat(40));
    await sleep(500);
    const settings = await react(pty, "\x13", SETTINGS[context.layout]);
    return {
      ...out,
      ...spread("echo10k", echoes),
      settingsOpen10kMs: settings.settledMs,
    };
  });
}

/** CPU and RSS over IDLE_SECONDS with no input: the bare composer, settings open, and a 10,000 message conversation. */
export async function idleCpu() {
  const out = {};
  const window = async (pty, dirs, name) => {
    await sleep(3000);
    const { cpuPercent, rssMb } = await resources(pty, dirs, () => sleep(IDLE_SECONDS * 1000));
    out[`${name}CpuPercent`] = cpuPercent;
    out[`${name}RssMb`] = rssMb;
  };
  await session(MOCKUP, async (pty, dirs) => {
    await window(pty, dirs, "idleHome");
    await react(pty, "\x13", SETTINGS[context.layout]);
    await window(pty, dirs, "idleSettings");
    await react(pty, ESC);
    await react(pty, "\x0b", PALETTE[context.layout]);
    await window(pty, dirs, "idlePalette");
  });
  await session(["--fixture", "history"], async (pty, dirs) => {
    await pty.waitFor((text) => text.includes("Answer 9999"), { timeoutMs: 30000 });
    await window(pty, dirs, "idle10k");
  });
  return out;
}

/** CPU and RSS while a long reply streams, and held-wheel scrolling during it. */
export async function streamCpu() {
  return session(["--fixture", "stream"], async (pty, dirs) => {
    await pty.waitFor((text) => text.includes("quick"), { timeoutMs: 30000 });
    await sleep(500);
    const { cpuPercent, rssMb } = await resources(pty, dirs, () => sleep(5000));
    const during = await wheel(pty, dirs, "wheelStream");
    return { streamCpuPercent: cpuPercent, streamRssMb: rssMb, ...during };
  });
}
