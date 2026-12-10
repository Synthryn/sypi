// What the daily-coding plugin walks share: a project to work in, slash commands and agent tool calls done as the walkthrough says.
import { command, ready, send } from "./kit.js";
import { idsOf } from "../lib/inspect.mjs";
import { expect } from "../lib/expect.mjs";
import { seedPluginWorkspace } from "../lib/plugin-workspace.mjs";

/** @type {[number, number][]} */
export const SIZES = [
  [150, 44],
  [45, 60],
];
export const BAD =
  /undefined|NaN|\[object Object\]|TypeError|ENOENT|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}/u;

export const screenText = async (app) => (await app.screen()).text.join("\n");

/** Esc closes the newest panel, a second one the next; a stray Esc in an empty composer is harmless. */
export async function closePanels(app, count = 2) {
  for (let i = 0; i < count; i += 1) {
    await app.press("Esc");
    await app.expectStable(undefined, { ms: 300 });
  }
}

const failures = (text) => text.split("Request failed").length;

/**
 * The fake model's calls that offer tools: a tool turn is two (the prompt, then the tool's result). Until the
 * result reaches the model, the newest asked line on screen may still be the previous turn's.
 */
export const toolRequests = (t) =>
  (t.fixture.model.log().match(/^REQ .* tools: \S/gmu) ?? []).length;

const flat = (value) => value.replace(/\s+/gu, "");

/**
 * Whether the screen shows `answer` below the newest `asked` line: the previous size's turn leaves the
 * same closing text on screen (its question may have scrolled away), and it says nothing about the
 * turn just asked for. Whitespace is ignored: a narrow screen wraps the asked line.
 */
export function answeredAfter(text, asked, answer) {
  const all = flat(text);
  // A tool's panel can cover the asked line; callers then rely on toolRequests to know the turn ran.
  return all.lastIndexOf(flat(answer)) > all.lastIndexOf(flat(asked));
}

/** The screen without elapsed-time counters: a running turn's timer changes every frame, so it says nothing about layout. */
const untimed = (screen) => screen.text.join("\n").replace(/\d+(\.\d+)?s\b/gu, "");

/**
 * Waits until the screen has stopped changing apart from elapsed-time counters. A press on a panel
 * that is still being republished is dropped, and the full-screen wait never settles under a timer.
 */
async function settled(app, ms = 800, timeoutMs = 15000) {
  const end = Date.now() + timeoutMs;
  let last = untimed(await app.screen());
  let since = Date.now();
  while (Date.now() - since < ms) {
    expect(Date.now() < end, `the screen kept changing for ${String(timeoutMs)} ms:\n${last}`);
    await new Promise((resolve) => setTimeout(resolve, 40));
    const now = untimed(await app.screen());
    if (now !== last) [last, since] = [now, Date.now()];
  }
}

/**
 * Taps `target`, wheeling the panel that shows `over` down until the target is on screen. Waits on
 * content, never on a still screen: a running turn's timer keeps ticking.
 */
export async function tapScrolled(app, target, over) {
  for (let i = 0; i < 12 && (await app.find(target)).length === 0; i += 1) {
    const before = untimed(await app.screen());
    await app.scroll(over, "down", 3);
    await app.waitFor((screen) => untimed(screen) !== before, { timeoutMs: 5000 });
  }
  await settled(app);
  // One click: focusing the button must not move it from under the pointer, so the press lands (the caller's wait on the outcome fails otherwise).
  await app.tap(target);
}

/** Fails when the screen shows an undefined, a raw id or an error object. */
export async function expectClean(app, what) {
  const text = await screenText(app);
  expect(!BAD.test(text), `${what} shows ${String(BAD.exec(text))}:\n${text}`);
  return text;
}

/**
 * The prompt and fake-model script that make the agent call `tool` with `args`.
 * The scripts go in the scenario's `fixture.scripts`; `prompt(tool)` is what the person types.
 */
export const toolScript = (tool, args) => [
  `use ${tool} now`,
  { steps: [{ tool, args }], final: `Done ${tool}.` },
];
export const prompt = (tool) => `Please use ${tool} now`;

/**
 * Asks the agent to use `tool`, approves what it asks (once), and returns the screen once the
 * turn is over: the tool card is in the transcript.
 */
export async function useTool(app, t, tool, { approve = true, failOk = false, choose } = {}) {
  // The fake model logs one request per model call, and only the call's last message: a tool's result is
  // not always that message (the runtime may append derived context after it), so count the calls.
  // A tool turn is two calls that offer tools (the prompt, then the result); the screen cannot count (older lines scroll away).
  const results = () => toolRequests(t);
  const before = results() + 1;
  const failedBefore = failures(await screenText(app));
  await send(app, prompt(tool));
  const end = Date.now() + 90000;
  for (;;) {
    const text = await screenText(app);
    if (answeredAfter(text, prompt(tool), `Done ${tool}.`) && results() > before) break;
    if (failOk && failures(text) > failedBefore) break;
    // A tool that waits on the person's decision in its panel: choose = { when, tap }.
    if (choose?.when.test(text)) {
      await tapScrolled(app, choose.tap, choose.when);
      // The panel covers the transcript; the card shows once the choice is in and the panel is closed.
      await app.waitFor(() => results() > before);
      await closePanels(app, 1);
      continue;
    }
    // The card is on the app's inspect channel before its pixels reach the screen text: the text still shows a card the click already closed.
    if (approve && (await app.clickIdIfShown("approval-once")))
      await app
        .waitFor(() => !idsOf(app.inspectFrame()).includes("approval-once"), { timeoutMs: 3000 })
        .catch(() => {});
    expect(Date.now() < end, `${tool}: the turn never finished:\n${text}`);
    await new Promise((resolve) => setTimeout(resolve, 300)); // a running turn's timer never lets the screen settle
  }
  await app.expectStable(undefined, { ms: 600 });
  // A turn that failed leaves the queue paused; the next prompt needs it running.
  if ((await app.find(/Resume queue/u)).length > 0) await app.tap(/Resume queue/u);
  return expectClean(app, `${tool} card`);
}

/** Types a slash line, waits for `shows`, checks nothing in it is broken, and closes what it opened. */
export async function runSlash(app, line, shows, { settle = 1500, close = 2 } = {}) {
  await command(app, line);
  await app.waitFor(shows, { timeoutMs: 20000 });
  await app.expectStable(undefined, { ms: settle });
  const text = await expectClean(app, line);
  await closePanels(app, close);
  return text;
}

/**
 * One scenario for a daily-coding plugin: `fixture` gets its package (and the project), and `steps`
 * run in the walkthrough's order at 150x44 and then 45x60 on one app.
 * steps: [(app, ctx) => Promise] where ctx = {cols, first}.
 */
export function walk({
  id,
  title,
  plugins,
  scripts = {},
  pluginSettings,
  settings,
  setup,
  steps,
  timeoutMs = 100000,
}) {
  return {
    id: `plugin-daily.${id}`,
    area: "plugin-daily",
    title,
    timeoutMs,
    fixture: { plugins, calm: true, scripts, pluginSettings, settings },
    async run(t) {
      seedPluginWorkspace(t.fixture.workspace);
      setup?.(t.fixture.workspace);
      const app = await ready(t, { cols: 150, rows: 44 });
      for (const [cols, rows] of SIZES) {
        await t.step(`${String(cols)}x${String(rows)}`, async () => {
          await app.resize(cols, rows);
          await app.expectStable(undefined, { ms: 400 });
          for (const step of steps) await step(app, { cols, first: cols === SIZES[0][0], t });
        });
      }
    },
  };
}

/** Fixture scripts for tools: { tool: args }. */
export const scriptsFor = (tools) =>
  Object.fromEntries(Object.entries(tools).map(([tool, args]) => toolScript(tool, args)));

/** A step that runs a slash command. */
export const slash = (line, shows, opts) => (app) => runSlash(app, line, shows, opts);

/** A step that asks for a tool and checks the card says `title`; only at the first size when `once`. */
export const tool =
  (name, title, { once = false, ...opts } = {}) =>
  async (app, ctx) => {
    if (once && !ctx.first) return;
    await useTool(app, ctx.t, name, opts);
    // A phone's card header cuts a long title short with an ellipsis, so the title is checked where it fits.
    // The card joins the transcript a moment after the turn's closing text.
    if (ctx.cols >= 100) await app.waitFor(title, { timeoutMs: 15000 });
  };
