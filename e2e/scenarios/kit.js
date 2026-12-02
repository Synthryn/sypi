// Shared helpers for the scenario files. `.js` on purpose: loadScenarios only imports `*.mjs`.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect } from "../lib/expect.mjs";
import { idsOf } from "../lib/inspect.mjs";

export const REPLY = "Fake model reply.";

/**
 * The fake model picks the script whose key occurs in the prompt (the newest request wins), so
 * prompts below contain their key: `please run echo`, `please read notes`.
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

/** After a click elsewhere the composer may have lost the cursor: click into it like a user would. */
async function focusComposer(app) {
  const { cursor } = await app.screen();
  if (cursor.hidden) await app.tap("Message SyPi");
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
  await app.tap({ text: "…", last: true });
  await app.waitFor(entry);
  await app.click(entry);
}

/**
 * Whether the product's inspect channel carries all of these test ids (it needs SYPI_E2E_INSPECT support and the ids merged).
 * Scenarios use ids as the primary selector when this is true and keep their text route until the product side has landed.
 */
export async function hasIds(app, ...ids) {
  if (!(await app.inspectAvailable({ timeoutMs: 1500 }))) return false;
  const present = idsOf(app.inspectFrame());
  return ids.every((id) => present.includes(id));
}

/** Number of requests the fake model has served. */
export const modelRequests = (t) => (t.fixture.model.log().match(/^REQ /gmu) ?? []).length;

/** The terminal cursor must sit where `target` ends on its row, plus `gap` cells (a mention inserts a trailing space). */
export async function expectCursorAfter(app, target, what, gap = 0) {
  const [hit] = await app.find(target);
  const { cursor } = await app.screen();
  expect(hit !== undefined, `${what}: ${target} is not on screen`);
  expect(
    cursor.y === hit.row && cursor.x === hit.col + hit.width + gap,
    `${what}: cursor is at col ${cursor.x} row ${cursor.y}, expected col ${hit.col + hit.width + gap} row ${hit.row}`,
  );
}

/**
 * Gives the home library history before the client ever offered the moved packages: a fresh home
 * records "nothing to offer" on its first launch, so that record is dropped again after one turn.
 */
export async function seedHistory(t) {
  const app = await ready(t);
  await sendAndWait(app, "make some history");
  await app.quit();
  const file = join(t.fixture.home, "config", "settings.toml");
  writeFileSync(
    file,
    readFileSync(file, "utf8")
      .split("\n")
      .filter((line) => !line.includes("upgradeNoticeDone"))
      .join("\n"),
  );
}
