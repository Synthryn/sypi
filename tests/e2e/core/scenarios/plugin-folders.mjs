// One plugin approval covers every folder of a profile: windows in two folders on one home. A plugin
// approved before that (its permission kept to one folder) asks once in another folder, and the
// answer, allow or refusal, holds everywhere without asking again.
import { randomUUID } from "node:crypto";
import { mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { expect } from "../lib/expect.mjs";
import { ROOT } from "../../../../scripts/qualify/lib.mjs";
import { workspaceFile } from "./kit.js";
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
  // A timeout leaves the folder question unanswered (639dc2fca), so the card promises to ask again instead of
  // counting down. At 45 columns the header cuts the hint to "Asks again later if you …".
  const card = (await app.text()).replace(/\s+/gu, " ");
  expect(
    card.includes("Asks again later") && !card.includes("Answers itself"),
    `the card still counts down:\n${card}`,
  );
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

const SPEC = `openapi: 3.0.3
info: { title: Pets, version: "1.0" }
paths:
  /pets:
    get:
      operationId: listPets
      responses: { "200": { description: ok } }
`;
const BROKEN = /reconciliation failed|blocked by lease/u;
// Use to the copy's mock answering measured at most 1.2 s quiet and 2.2 s under load (4 busy
// cores). 15 s keeps well over 25% above that; the unfixed join stalls about 29 s, then fails.
const JOIN_BOUND_MS = 15000;

/**
 * `/mock start` in this window; returns the server address it names and whether the server was
 * already running. The server and its random port live in the plugin host's memory: a host that
 * restarted has neither, so the address doubles as the host instance's identity.
 */
async function mockStart(app) {
  const since = await app.mark();
  await slash(app, "/mock start");
  const said = /running\s+at\s+(http:\/\/[\d.]+:\d+)/u;
  await app.waitFor(async () => Boolean(await app.seen(said, { since })), { timeoutMs: 20000 });
  const text = await app.text();
  const url = text.match(said)?.[1];
  expect(url, `no server address in:\n${text}`);
  return { url, already: /already\s+running\s+at/u.test(text) };
}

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
  {
    id: "plugin-host.profile-copy-join",
    area: "plugin-host",
    title:
      "A profile copy used in a second window of the folder starts its single-writer plugin while the first window's keeps running",
    timeoutMs: 240000,
    fixture: { plugins: ["api-mock"], calm: true },
    async run(t) {
      workspaceFile(t, "openapi.yaml", SPEC);
      const one = await ready(t);
      const first = await t.step("window 1: the mock starts in Default's host", () =>
        mockStart(one),
      );
      expect(!first.already, "window 1's mock was running before it was started");
      const two = await ready(t);
      await t.step("window 2: copy the profile", async () => {
        await slash(two, "/profile");
        await two.waitId("profile-copy");
        await two.clickId("profile-copy");
        await two.waitFor("name of the copy");
        await two.type("Twin");
        await two.waitFor("Twin");
        await two.press("Enter");
        await two.waitFor("Copied into Twin", { timeoutMs: 15000 });
      });
      const used = await t.step("window 2: use the copy", async () => {
        await two.clickId("profile-use");
        const settled = /Twin\s+in use|could not|failed|superseded/iu;
        await two.waitFor(async () => settled.test(await two.text()), { timeoutMs: 15000 });
        expect(
          /Twin\s+in use/u.test(await two.text()),
          `Use left another profile in use:\n${await two.text()}`,
        );
        const at = Date.now();
        await two.press("Escape");
        await two.waitFor("Message SyPi", { timeoutMs: 15000 });
        return at;
      });
      await t.step("window 2: the copy's own mock starts within the bound", async () => {
        const own = await mockStart(two);
        const ms = Date.now() - used;
        t.note(`join: ${ms} ms from Use to the copy's mock answering`);
        expect(
          ms <= JOIN_BOUND_MS,
          `the copy's plugin answered after ${ms} ms (bound ${JOIN_BOUND_MS})`,
        );
        expect(
          !own.already && own.url !== first.url,
          `the copy answered with Default's server ${first.url}`,
        );
      });
      await t.step("window 1: the same host still runs its server", async () => {
        // The panel keeps the first start's notice, so only the reply to this start proves anything:
        // a host that restarted has no server and starts a new one instead of saying it runs.
        const since = await one.mark();
        await slash(one, "/mock start");
        const still = new RegExp(
          `already\\s+running\\s+at\\s+${first.url.replaceAll(".", "\\.")}`,
          "u",
        );
        await one.waitFor(async () => Boolean(await one.seen(still, { since })), {
          timeoutMs: 20000,
        });
      });
      await t.step("neither window reported a failed reconciliation", async () => {
        for (const [app, name] of [
          [one, "window 1"],
          [two, "window 2"],
        ]) {
          const hit = await app.seen(BROKEN, { since: 0 });
          expect(!hit, `${name} showed a failed reconciliation (frame ${hit?.seq})`);
        }
      });
    },
  },
];
