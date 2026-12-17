// Shared by zen*.mjs: launch in the Zen interface, and the screen facts its contracts read.
import { expect } from "../lib/expect.mjs";

export const ZEN = [
  "--set",
  "ui.mode=zen",
  // The row these scenarios read: model then folder (the shared Left and Right segments).
  "--set",
  "statusline.left=model,workspace",
  "--set",
  "statusline.right=",
];
export const REPLY = "Fake model reply.";
/** What only the Full interface draws: the header buttons and the status-line segments' buttons. */
export const FULL_CHROME = /^(button-|statusline-)/u;

export const idsOf = (app) => (app.inspectFrame()?.nodes ?? []).map((node) => node.testId);
export const rowsOf = (screen) => screen.text.map((row) => row.trimEnd());
export const countRows = (screen, needle) =>
  rowsOf(screen).filter((row) => row.includes(needle)).length;

/** Launches in Zen (or Full without ZEN) and waits for the composer to take focus. */
export async function ready(t, { zen = true, args = [], ...opts } = {}) {
  const app = t.launch({ ...opts, args: [...(zen ? ZEN : []), ...args] });
  await app.waitFor("Message SyPi", { timeoutMs: 90000 });
  // Until the runtime has answered the welcome says "Choose a model" and the status row is blank; keys sent then can be lost.
  if (zen)
    await app.waitFor(
      (s) =>
        /Model: fake-model/u.test(s.text.join("\n")) && /fake-model/u.test(s.text.at(-1) ?? ""),
      { timeoutMs: 90000 },
    );
  await app.expectFocused("composer-input");
  return app;
}

/** Types a slash command, waits for it to show, and runs it. */
export async function slash(app, command) {
  await app.expectStable(undefined, { ms: 300 }); // an overlay still closing swallows the first keys
  await app.type(command);
  await app.waitFor(command);
  await app.expectStable(undefined, { ms: 300 });
  await app.press("Enter");
}

/** The screen once the client has drawn at this size and is not mid-frame. */
export async function atSize(app, cols, rows) {
  await app.waitFor(
    (s) => {
      const frame = app.inspectFrame();
      return (
        !s.live && frame?.cols === cols && s.cols === cols && s.rows === rows // the frame's rows are the footer's, not the terminal's
      );
    },
    { timeoutMs: 20000 },
  );
  await app.expectStable(undefined, { ms: 500 });
  return app.screen();
}

/**
 * The one-row footer a Zen screen ends with: the status row at the bottom, a rule above it, the
 * composer line above that. Returns the rows so a scenario reads the status text.
 */
export function expectFooter(screen, { status } = {}) {
  const rows = rowsOf(screen);
  const last = rows.at(-1) ?? "";
  expect(last.trim() !== "", "the status row (last screen row) is empty");
  expect(
    /^\s*─+\s*$/u.test(rows.at(-2) ?? ""),
    `no rule above the status row:\n${rows.slice(-4).join("\n")}`,
  );
  expect(
    rows.at(-3)?.includes("Message SyPi") || rows.at(-3)?.trim().startsWith("›"),
    `no composer line above the rule:\n${rows.slice(-4).join("\n")}`,
  );
  expect(
    rows.every((row) => row.length <= screen.cols),
    "a row is wider than the screen",
  );
  if (status !== undefined)
    expect(status.test(last), `status row ${JSON.stringify(last)} !~ ${status}`);
  return rows;
}

/** Waits for the status row to read `status`, then checks the footer's shape. */
export async function footerShows(app, status) {
  await app.waitFor((s) => status.test(rowsOf(s).at(-1) ?? ""), { timeoutMs: 20000 });
  await app.expectStable(undefined, { ms: 500 });
  return expectFooter(await app.screen(), { status });
}
