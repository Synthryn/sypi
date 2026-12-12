// Shared helpers for the scenario files. `.js` on purpose: loadScenarios only imports `*.mjs`.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect } from "../lib/expect.mjs";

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
  // Clicks need SGR mouse reporting, which the app switches on a moment after the first frame. The
  // input probe toggles mouse modes earlier, so wait for the reporting pair, not just any mode.
  await app.waitFor(async ({ mouse }) => mouse.includes("1006") && mouse.includes("1003"), {
    timeoutMs: 15000,
  });
  await app.expectFocused("composer-input"); // keys typed before focus lands are lost
  return app;
}

/** After a click elsewhere the composer may have lost the cursor: click into it like a user would. */
async function focusComposer(app) {
  await app.expectStable(undefined, { ms: 300 }); // a session swap (/fork, /new) remounts the composer and drops focus
  if (!(await app.stateOf("composer-input")).focused) await app.clickId("composer-input");
  await app.expectFocused("composer-input");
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

/** Opens the card's "…" menu and picks the entry `approval-more-<key>` (`session`, `pattern-program`, ...). */
export async function approvalMenu(app, key) {
  await app.clickId("approval-more");
  await app.clickId(`approval-more-${key}`);
}

/**
 * The composer's draft row: the toolbar row (`+ ... Send`) at wide sizes, where the text shares it, and the
 * row above it on a narrow window, where the toolbar sits alone under the text.
 */
export function composerRow(screen) {
  const at = screen.text.findLastIndex((line) => line.includes("Send") && line.includes("+"));
  if (at < 0) return undefined;
  const alone = !/[\p{L}\p{N}]/u.test(screen.text[at].replace("Send", ""));
  if (!alone) return screen.text[at];
  return screen.text.slice(0, at).findLast((line) => line.trim() !== "");
}

/** Number of requests the fake model has served. */
export const modelRequests = (t) => (t.fixture.model.log().match(/^REQ /gmu) ?? []).length;

/**
 * The terminal cursor must sit where `target` ends on its row, plus `gap` cells (a mention inserts a trailing space).
 * A controlled value the app replaced is painted first and its caret moved to the end in the next frame,
 * so the cursor is judged on a settled screen, not on whichever frame the first poll catches.
 */
export async function expectCursorAfter(app, target, what, gap = 0) {
  const [first] = await app.find(target);
  expect(first !== undefined, `${what}: ${target} is not on screen`);
  await app.waitFor(
    async ({ cursor, live }) => {
      const [hit] = await app.find(target);
      return (
        !live && hit !== undefined && cursor.y === hit.row && cursor.x === hit.col + hit.width + gap
      );
    },
    { timeoutMs: 5000 },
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

/**
 * The list shows the package as enabled as soon as it contributes, while the install is still
 * re-reading the profile draft; its notice appears when that is done (a draft edit before then is lost).
 */
export async function installed(app) {
  await app.waitFor(/enabled/u, { timeoutMs: 40000 });
  await app.waitFor(/Installed \S+ \d+\.\d+|Profile refreshed/u, { timeoutMs: 20000 });
}
