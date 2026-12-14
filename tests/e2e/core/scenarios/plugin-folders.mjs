// One plugin approval covers every folder of a profile: windows in two folders on one home. A plugin
// approved before that (its permission kept to one folder) asks once in another folder, and the
// answer, allow or refusal, holds everywhere without asking again.
import { randomUUID } from "node:crypto";
import { mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { expect } from "../lib/expect.mjs";
import { ROOT } from "../../../../scripts/qualify/lib.mjs";
import {
  confirmInstall,
  openExtensions,
  pluginDir,
  ready,
  slash,
  typePath,
} from "./plugin-host.mjs";

const QUESTION = "has permission only in";
const NEEDS = /Needs permission/u;
const ENABLED = /cost-guard\s+v0\.1\.0\s+enabled/u;

/** A folder beside the fixture's own, as the runtime names it. */
function folder(t, name) {
  const dir = join(t.fixture.root, name);
  mkdirSync(dir, { recursive: true });
  return realpathSync(dir);
}

/**
 * Rewrites the stopped seeding runtime's active grants as kept to `dir` alone, as every plugin
 * approved before approvals covered every folder was. Returns how many grants moved.
 */
async function keepToFolder(state, dir) {
  const { DatabaseSync } = await import("node:sqlite");
  const path = join(state, "journal.sqlite");
  const db = new DatabaseSync(path, { readOnly: true });
  const profiles = db
    .prepare("SELECT DISTINCT profile_id AS id FROM authority_grants_v4")
    .all()
    .map((row) => row.id);
  db.close();
  const { openJournal } = await import(
    pathToFileURL(join(ROOT, "dist/packages/runtime/src/storage/journal.js")).href
  );
  const journal = await openJournal(path);
  let total = 0;
  try {
    const store = journal.grants;
    for (const profileId of profiles) {
      const moved = (await store.read(profileId)).grants.filter((g) => g.status === "active");
      for (const grant of moved) {
        const now = await store.read(profileId);
        await store.revoke({
          profileId,
          incarnation: now.incarnation,
          expectedEpoch: now.epoch,
          grantId: grant.id,
          expectedRevision: grant.revision,
          revokedAt: new Date().toISOString(),
        });
      }
      if (moved.length === 0) continue;
      const now = await store.read(profileId);
      const consentId = randomUUID();
      await store.approve(
        moved.map((grant) => ({
          approvalId: randomUUID(),
          consentId,
          profileId,
          workspaceId: dir,
          incarnation: now.incarnation,
          expectedEpoch: now.epoch,
          userOrigin: "user",
          executionId: consentId,
          configRevision: "config",
          operationDigest: grant.id,
          riskRevision: grant.id,
          scope: { kind: "workspace", workspaceId: dir },
          selector: grant.selector,
          grantId: randomUUID(),
          highRiskConfirmed: true,
        })),
        new Date().toISOString(),
      );
      total += moved.length;
    }
  } finally {
    await journal.close();
  }
  return total;
}

/** The plugin's command answers in this window. */
async function budgetWorks(app) {
  await slash(app, "/budget");
  await app.waitFor("Remaining budget", { timeoutMs: 20000 });
}

/** Opens the Plugins page, waits for the card to read `state`, and closes the page again. */
async function cardReads(app, t, state) {
  await openExtensions(app, t);
  await app.waitFor(state, { timeoutMs: 20000 });
  if (state === ENABLED) expect(!NEEDS.test(await app.text()), "card also reads needs-permission");
  await app.press("Escape");
  await app.waitGone("Plugin folder path");
}

/** The window never showed the folder question, from its first frame on. */
async function neverAsked(app, where) {
  const hit = await app.seen(QUESTION, { since: 0 });
  expect(!hit, `${where} was asked for permission again (frame ${hit?.seq})`);
}

/**
 * Opens a window in `dir` that is asked the one folder question (the card stands in for the composer),
 * checks it names the granted folder, answers `answer`, and waits for the window to say `toast`
 * about it; leaves the window at its composer.
 */
async function answerQuestion(t, dir, granted, answer, toast) {
  const app = t.launch({ workspace: dir });
  await app.waitFor(QUESTION, { timeoutMs: 30000 });
  // Taps need SGR mouse reporting, which the app switches on a moment after the first frame.
  await app.waitFor(async ({ mouse }) => mouse.includes("1006") && mouse.includes("1003"), {
    timeoutMs: 15000,
  });
  const name = granted.split("/").at(-1);
  expect((await app.text()).includes(name), `the question does not name ${granted}`);
  await app.tapId(`ask-option-${answer}`);
  const since = await app.mark();
  await app.tapId("ask-submit");
  await app.waitGone(QUESTION);
  await app.waitFor("Message SyPi");
  // The toast lasts four seconds, which a loaded machine can spend reaching the composer: any frame since Submit counts.
  await app.waitFor(async () => Boolean(await app.seen(toast, { since })), { timeoutMs: 15000 });
  return app;
}

const legacy = { plugins: ["cost-guard"], calm: true };

export default [
  {
    id: "plugin-host.every-folder",
    area: "plugin-host",
    title:
      "A plugin installed in one folder works in another folder of the same profile without asking again",
    timeoutMs: 180000,
    async run(t) {
      const a = await ready(t);
      await t.step("the review says the permissions apply in every folder; Install", async () => {
        await openExtensions(a, t);
        await typePath(a, await pluginDir("cost-guard"));
        await a.press("Enter");
        await a.waitFor("These apply in every folder.", { timeoutMs: 20000 });
        await confirmInstall(a);
        await a.waitFor(ENABLED, { timeoutMs: 40000 });
        await a.press("Escape");
        await a.waitGone("Plugin folder path");
        await budgetWorks(a);
      });
      const b = await ready(t, { workspace: folder(t, "B") });
      await t.step("folder B: the plugin is on and its command answers", async () => {
        await cardReads(b, t, ENABLED);
        await budgetWorks(b);
      });
      await t.step("folder B was never asked", () => neverAsked(b, "folder B"));
    },
  },
  {
    id: "plugin-host.folder-allow",
    area: "plugin-host",
    title:
      "A plugin kept to one folder asks once in another; once allowed it works there and a third folder is not asked",
    timeoutMs: 180000,
    fixture: legacy,
    async run(t) {
      const granted = realpathSync(t.fixture.workspace);
      const moved = await keepToFolder(t.fixture.state, granted);
      expect(moved > 0, "the seeded plugin holds no grant to keep to its folder");
      const b = await t.step("folder B asks once; Give it permission", () =>
        answerQuestion(t, folder(t, "B"), granted, "give-it-permission", /can now work in/u),
      );
      await t.step("folder B: the plugin is on and its command answers", async () => {
        await cardReads(b, t, ENABLED);
        await budgetWorks(b);
      });
      const c = await ready(t, { workspace: folder(t, "C") });
      await t.step("folder C: works without asking", async () => {
        await cardReads(c, t, ENABLED);
        await budgetWorks(c);
        await neverAsked(c, "folder C");
      });
    },
  },
  {
    id: "plugin-host.folder-deny",
    area: "plugin-host",
    title:
      "A plugin refused outside its folder reads needs-permission everywhere else without asking again, and still works in its own folder",
    timeoutMs: 180000,
    fixture: legacy,
    async run(t) {
      const granted = realpathSync(t.fixture.workspace);
      const moved = await keepToFolder(t.fixture.state, granted);
      expect(moved > 0, "the seeded plugin holds no grant to keep to its folder");
      const B = folder(t, "B");
      const b = await t.step("folder B asks once; Don't allow", () =>
        answerQuestion(t, B, granted, "don-t-allow", /stays off outside/u),
      );
      await t.step("folder B: the card reads needs-permission and offers it", async () => {
        await openExtensions(b, t);
        await b.waitFor(NEEDS, { timeoutMs: 20000 });
        await b.waitIdPrefix("extension-permission-");
        await b.press("Escape");
        await b.waitGone("Plugin folder path");
      });
      await t.step("a new window in folder B is not asked again", async () => {
        await b.quit();
        const again = await ready(t, { workspace: B });
        await cardReads(again, t, NEEDS);
        await neverAsked(again, "folder B, reopened");
      });
      const c = await ready(t, { workspace: folder(t, "C") });
      await t.step("folder C: needs-permission without asking", async () => {
        await cardReads(c, t, NEEDS);
        await neverAsked(c, "folder C");
      });
      const a = await ready(t);
      await t.step("its own folder: on, and its command answers", async () => {
        await cardReads(a, t, ENABLED);
        await budgetWorks(a);
        await neverAsked(a, "its own folder");
      });
    },
  },
];
