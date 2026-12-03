// What the daily-coding plugin walks share: a project to work in, slash commands and agent tool calls done as the walkthrough says.
import { command, ready, send } from "./kit.js";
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
  const row = (await app.find(target))[0].row;
  await app.tap(target);
  // The first click on a scrolled panel's button focuses it and the panel moves under the pointer; the press is the next click, where the button now is.
  await settled(app);
  if ((await app.find(target)).some((hit) => hit.row !== row)) await app.tap(target);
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
  // The fake model logs one request per tool result; the screen cannot count (a long transcript scrolls its older lines away).
  const needle = new RegExp(`contributionId\\\\":\\\\"${tool.replaceAll(".", "\\.")}\\\\"`, "gu");
  const results = () => (t.fixture.model.log().match(needle) ?? []).length;
  const before = results();
  const failedBefore = failures(await screenText(app));
  await send(app, prompt(tool));
  const end = Date.now() + 90000;
  for (;;) {
    const text = await screenText(app);
    if (text.includes(`Done ${tool}.`) && (failOk || results() > before)) break;
    if (failOk && failures(text) > failedBefore) break;
    // A tool that waits on the person's decision in its panel: choose = { when, tap }.
    if (choose?.when.test(text)) {
      await tapScrolled(app, choose.tap, choose.when);
      // The panel covers the transcript; the card shows once the choice is in and the panel is closed.
      await app.waitFor(() => results() > before);
      await closePanels(app, 1);
      continue;
    }
    if (/Allow once/u.test(text) && approve) await app.clickId("approval-once");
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
  setup,
  steps,
  timeoutMs = 100000,
}) {
  return {
    id: `plugin-daily.${id}`,
    area: "plugin-daily",
    title,
    timeoutMs,
    fixture: { plugins, calm: true, scripts, pluginSettings },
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
    const text = await useTool(app, ctx.t, name, opts);
    // A phone's card header cuts a long title short with an ellipsis, so the title is checked where it fits.
    if (ctx.cols >= 100)
      expect(title.test(text), `${name}: no card titled ${String(title)}:\n${text}`);
  };
