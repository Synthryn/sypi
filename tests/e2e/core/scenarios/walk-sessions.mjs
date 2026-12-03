// WALKTHROUGH.md part 3 (13-15): sessions, profiles, permissions, done the way a person does them.
import { expect } from "../lib/expect.mjs";
import { command, ready, sendAndWait } from "./kit.js";

/** Test ids of the profile rows the open picker lists. */
const profileRows = (app) =>
  (app.inspectFrame()?.nodes ?? []).filter((n) => n.testId.startsWith("profile-row-"));

/** Opens /profile and returns how many profiles it lists. */
async function profileCount(app) {
  await command(app, "/profile");
  await app.waitId("profile-use");
  await app.expectStable(undefined, { ms: 400 });
  return profileRows(app).length;
}

/** Waits for text that may wrap at a narrow size: the screen's words joined by single spaces. */
const flat = async (app) => (await app.text()).replace(/\s+/gu, " ");
const seen = (app, pattern, options) =>
  app.waitFor(async () => pattern.test(await flat(app)), options);
const unseen = (app, pattern, options) =>
  app.waitFor(async () => !pattern.test(await flat(app)), options);

export default [
  {
    id: "walk.sessions-library",
    area: "walk",
    title:
      "13.1-13.2 /new twice then /resume: sessions stay in the profile, search narrows, an old one reloads whole, a fork stays in the profile",
    timeoutMs: 150000,
    fixture: { settings: '[library]\ntitles = "local"\n' },
    async run(t) {
      const app = await ready(t);
      await sendAndWait(app, "alpha topic");
      await command(app, "/new");
      await app.waitGone("alpha topic", { timeoutMs: 20000 });
      await sendAndWait(app, "bravo topic");
      await command(app, "/new");
      await app.waitGone("bravo topic", { timeoutMs: 20000 });
      await sendAndWait(app, "charlie topic");
      await t.step("new sessions add no profile copies", async () => {
        expect((await profileCount(app)) === 1, "/profile lists more than the one profile");
        await app.press("Esc");
        await app.waitFor("Message SyPi");
      });
      await t.step("/resume lists the three, named after their first message", async () => {
        await command(app, "/resume");
        await app.waitFor(/3 of 3/u, { timeoutMs: 15000 });
        await app.waitFor(/○\s+alpha topic/u);
        await app.waitFor(/○\s+charlie topic/u);
      });
      await t.step("search narrows to one and Enter loads the whole conversation", async () => {
        await app.type("alpha");
        await app.waitFor(/1 of 3/u, { timeoutMs: 15000 });
        await app.press("Enter");
        await app.waitGone("Search sessions", { timeoutMs: 15000 });
        await app.waitFor("alpha topic", { timeoutMs: 20000 });
        await app.waitFor("Fake model reply.");
        expect(!/charlie topic/u.test(await app.text()), "the other session is still shown");
      });
      await t.step("/fork keeps the profile and the library lists four", async () => {
        await command(app, "/fork");
        await app.expectStable(undefined, { ms: 800 });
        await app.waitFor("alpha topic");
        await command(app, "/resume");
        await app.waitFor(/4 of 4/u, { timeoutMs: 15000 });
        await app.press("Esc");
        expect((await profileCount(app)) === 1, "the fork made a profile");
        await app.press("Esc");
      });
      await t.step("Ctrl+D archives one from the list", async () => {
        await command(app, "/resume");
        await app.waitFor(/4 of 4/u, { timeoutMs: 15000 });
        await app.press("Ctrl+D");
        await app.waitFor(/3 of 3/u, { timeoutMs: 15000 });
      });
    },
  },
  {
    id: "walk.sessions-switch-profile",
    area: "walk",
    title:
      "13.2 Sessions belong to their profile: the other profile lists none, and switching back lists and resumes the one left open",
    timeoutMs: 120000,
    async run(t) {
      const app = await ready(t);
      await sendAndWait(app, "keep this open");
      await command(app, "/profile");
      await app.clickId("profile-new");
      await app.waitFor("name of the new profile");
      await app.type("Other");
      await app.press("Enter");
      await app.waitId("profile-row-other", { timeoutMs: 15000 });
      await app.clickId("profile-use");
      await app.waitFor("Now using Other", { timeoutMs: 15000 });
      await app.press("Esc");
      await t.step("Use alone swaps the transcript to the profile's own session", async () => {
        await app.waitGone("keep this open", { timeoutMs: 20000 });
      });
      await t.step("the other profile starts with no sessions", async () => {
        await command(app, "/new");
        await app.waitGone("keep this open", { timeoutMs: 20000 });
        await command(app, "/resume");
        await app.waitFor(/0 of 0/u, { timeoutMs: 15000 });
        await app.press("Esc");
      });
      await t.step("switching back lists the earlier session and it loads whole", async () => {
        await command(app, "/profile");
        await app.clickId("profile-row-default");
        await app.clickId("profile-use");
        await app.waitFor("Now using Default", { timeoutMs: 15000 });
        await app.press("Esc");
        await command(app, "/resume");
        await app.waitFor(/1 of 1/u, { timeoutMs: 15000 });
        await app.press("Enter");
        await app.waitFor("keep this open", { timeoutMs: 30000 });
        await app.waitFor("Fake model reply.");
      });
    },
  },
  {
    id: "walk.compact-feedback",
    area: "walk",
    title:
      "13.3 /compact says it is queued, and the next message ends in a notice that says what happened",
    async run(t) {
      const app = await ready(t);
      await sendAndWait(app, "a longer session");
      await command(app, "/compact");
      await seen(app, /Compaction queued/u, { timeoutMs: 15000 });
      await sendAndWait(app, "go on");
      await t.step("the queue notice is replaced by an outcome notice", async () => {
        await unseen(app, /Compaction queued/u, { timeoutMs: 30000 });
        await seen(app, /Compaction (did not finish|finished|done)|Compacted/u, {
          timeoutMs: 30000,
        });
      });
    },
  },
];
