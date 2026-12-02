// Shared helpers for the scenario files. `.js` on purpose: loadScenarios only imports `*.mjs`.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect } from "../lib/expect.mjs";

export const REPLY = "Fake model reply.";

/**
 * The fake model picks a script whose key ends the prompt (the newest request wins), so every
 * prompt below ends with its key: `please run echo`, `please read notes`.
 */
export const echoArgs = {
  executable: "/bin/echo",
  argv: ["e2e-ran-ok"],
  cwd: ".",
  why: "say hello",
};
export const echoStep = { tool: "command", args: echoArgs };
export const writeStep = (path, content) => ({
  tool: "write",
  args: { path, mode: "create", expectedRevision: "target-absent", content },
});
export const readStep = { tool: "read", args: { path: "notes.txt", range: null } };
export const text = (value) => ({ steps: [{ text: value }] });

/** Launches and waits for the composer. */
export async function ready(t, opts = {}) {
  const app = t.launch(opts);
  await app.waitFor("Message SyPi", { timeoutMs: 30000 });
  // Clicks need SGR mouse reporting, which the app switches on a moment after the first frame.
  await app.waitFor(async (screen) => screen.mouse.length > 0, { timeoutMs: 15000 });
  return app;
}

/**
 * Clicks a target once it has been on screen unchanged for a moment: a click that lands while the
 * layout is still settling is not what a user does (they see the button first).
 */
export async function tap(app, target, opts = {}) {
  await app.waitFor(target);
  await app.expectStable(target, { ms: 400 });
  await app.click(target, opts);
}

/** After a click elsewhere the composer may have lost the cursor: click into it like a user would. */
async function focusComposer(app) {
  const { cursor } = await app.screen();
  if (cursor.hidden) await tap(app, "Message SyPi");
}

/** Types a message, waits until it is in the composer, presses Enter. */
export async function send(app, message) {
  await focusComposer(app);
  await app.type(message);
  await app.waitFor(message);
  await app.press("Enter");
}

export async function sendAndWait(app, message, answer = REPLY) {
  await send(app, message);
  await app.waitFor(answer, { timeoutMs: 30000 });
}

/** Types a slash command (the menu shows it) and runs it. */
export async function command(app, line) {
  await focusComposer(app);
  await app.type(line);
  await app.waitFor(line);
  await app.expectStable(undefined, { ms: 300 }); // the menu is still filling; Enter too early sends the text
  await app.press("Enter");
}

export function workspaceFile(t, name, content = "x\n") {
  writeFileSync(join(t.fixture.workspace, name), content);
}

/** Waits for an approval card (the primary button reads "Allow once"). */
export const approval = (app) => app.waitFor(/Allow once/u, { timeoutMs: 30000 });

/** Opens the card's "…" menu and picks an entry. */
export async function approvalMenu(app, entry) {
  await tap(app, { text: "…", last: true });
  await app.waitFor(entry);
  await app.click(entry);
}

/** Number of requests the fake model has served. */
export const modelRequests = (t) => (t.fixture.model.log().match(/^REQ /gmu) ?? []).length;

/** Decoded OSC 52 clipboard writes the client emitted (what "copy" put on the clipboard). */
export async function clipboard(app) {
  const tail = await app.tail(200000);
  const out = [];
  for (const match of tail.matchAll(/\]52;[a-z]*;([A-Za-z0-9+/=]+)/gu))
    out.push(Buffer.from(match[1], "base64").toString("utf8"));
  return out;
}

/** The terminal cursor must sit exactly where `target` ends on its row. */
export async function expectCursorAfter(app, target, what) {
  const [hit] = await app.find(target);
  const { cursor } = await app.screen();
  expect(hit !== undefined, `${what}: ${target} is not on screen`);
  expect(
    cursor.y === hit.row && cursor.x === hit.col + hit.width,
    `${what}: cursor is at col ${cursor.x} row ${cursor.y}, expected col ${hit.col + hit.width} row ${hit.row}`,
  );
}

/** Alt+<letter> as a terminal speaking the Kitty keyboard protocol sends it (plain `ESC o` is ambiguous with SS3). */
export const altKey = (app, letter) => app.type(`\x1b[${letter.charCodeAt(0)};3u`);
