// Interaction scenarios per layout and terminal: open a surface to its settled frame, close it,
// type bursts, typing with tool cards. "Settled" = the last output burst of the reaction.
import { median, percentile, scratch, sleep } from "./lib.mjs";
import { react, session } from "./drive.mjs";
import { context, echo, launch } from "./scenarios.mjs";

const MOCKUP = ["--fixture-provider", "--fixture-scenario", "mockup"];
// Each layout's palette and settings sheet draw different text; minimal's palette is its slash menu.
const MARKERS = {
  full: { palette: ["\x0b", "Type a command"], settings: "Search settings" },
  zen: { palette: ["\x0b", "Command palette"], settings: "Settings" },
  minimal: { palette: ["/", "Help and first steps"], settings: "Search settings" },
};
const CTRL_S = "\x13";
const CTRL_O = "\x0f";
const ESC = "\x1b";
const ALT_O = "\x1bo";

const med = (values) => median(values);
/** Opens and closes one surface three times; the medians of the three. */
async function cycle(pty, open, marker, close = ESC, between) {
  const opened = [];
  const closed = [];
  for (let i = 0; i < 3; i++) {
    opened.push((await react(pty, open, marker)).settledMs);
    if (between !== undefined && i === 0) await between();
    closed.push((await react(pty, close)).settledMs);
    pty.send("\x15"); // minimal's palette leaves its "/" in the composer
    await sleep(300);
  }
  return { open: med(opened), close: med(closed) };
}

/** Palette, settings (and a page switch), sessions and the model picker: open and Esc-close to the settled frame. */
export async function surfaces() {
  return session(MOCKUP, async (pty) => {
    const out = {};
    const marks = MARKERS[context.layout];
    const palette = await cycle(pty, ...marks.palette);
    Object.assign(out, { paletteOpenMs: palette.open, escCloseMs: palette.close });
    let page;
    const settings = await cycle(pty, CTRL_S, marks.settings, ESC, async () => {
      // The sidebar's next page, then back: the page switch inside an open settings sheet.
      page = (await react(pty, "\x1b[B")).settledMs;
    });
    Object.assign(out, { settingsOpenMs: settings.open, settingsPageMs: page });
    out.sessionsOpenMs = (await cycle(pty, CTRL_O, "Search sessions")).open;
    // The picker is a slash command: type it first, then time only the Enter that opens it.
    const model = [];
    for (let i = 0; i < 3; i++) {
      await react(pty, "/model");
      model.push((await react(pty, "\r", "Search mode")).settledMs);
      await react(pty, ESC);
      pty.send("\x15");
      await sleep(300);
    }
    out.modelOpenMs = med(model);
    return out;
  });
}

/** A permission dialog: time from the allow key to the first frame answering it. */
export async function permission() {
  const dirs = scratch("perm");
  const pty = launch(dirs, ["--fixture", "tools", "--fixture-approval", "manual"]);
  try {
    await pty.waitFor((text) => text.includes("Permission needed"), { timeoutMs: 30000 });
    await sleep(1500);
    return { permissionAllowMs: (await react(pty, ALT_O)).firstMs };
  } finally {
    await pty.stop();
    dirs.remove();
  }
}

/** 30 keys 10 ms apart: delay from the last key to its echo, and burst size seen. */
export async function typing() {
  return session(["--fixture", "answer"], async (pty) => {
    const runs = [];
    for (let round = 0; round < 3; round++) {
      const chars = Array.from({ length: 30 }, (_, i) =>
        String.fromCodePoint(0x4e00 + 100 * round + i),
      );
      const startedAt = Date.now();
      for (const char of chars.slice(0, -1)) {
        pty.send(char);
        await sleep(10);
      }
      const sentAt = Date.now();
      pty.send(chars.at(-1));
      const done = await pty.waitFor((text) => text.includes(chars.at(-1)), {
        after: startedAt,
        timeoutMs: 5000,
      });
      runs.push([done.t - sentAt, done.t - startedAt]);
      await sleep(300);
      pty.send("\x7f".repeat(30));
      await sleep(500);
    }
    return {
      typingBurstLastMs: med(runs.map((run) => run[0])),
      typingBurstTotalMs: med(runs.map((run) => run[1])),
    };
  });
}

/** Typing while a tool card is still running, then once the cards have settled. */
export async function toolCards() {
  return session(["--fixture", "tools"], async (pty) => {
    await pty.waitFor((text) => text.includes("tests"), { timeoutMs: 30000 });
    const during = [];
    for (let i = 0; i < 20; i++) {
      during.push(await echo(pty));
      await sleep(40);
    }
    await sleep(8000);
    const after = [];
    for (let i = 0; i < 30; i++) {
      after.push(await echo(pty));
      await sleep(40);
    }
    return {
      echoToolStreamP95Ms: percentile(during, 95),
      echoToolCardsP95Ms: percentile(after, 95),
    };
  });
}
