// Profiles: picker, editor, transfer, starters, grants.
import { expect } from "../lib/expect.mjs";
import { command, ready } from "./kit.js";

export default [
  {
    id: "profiles.pick",
    area: "profiles",
    title:
      "/profile opens the picker listing Default; New profile creates one and Use switches to it",
    async run(t) {
      const app = await ready(t);
      await command(app, "/profile");
      await t.step("the picker lists the current profile and the actions", async () => {
        // A phone shows the actions as icon buttons, so they are found by id.
        await app.waitId("profile-new");
        await app.waitId("profile-copy");
        await app.waitFor("Default");
      });
      await t.step("New profile adds a second profile", async () => {
        await app.clickId("profile-new");
        await app.waitFor("name of the new profile");
        await app.type("Reviewer");
        await app.waitFor("Reviewer");
        await app.press("Enter");
        // "Reviewer" is already on screen as typed; the notice marks the create done. Until then Use is a
        // no-op (125b65429), even when the frame before the create began still drew it enabled.
        await app.waitFor("Created Reviewer", { timeoutMs: 15000 });
      });
      await t.step("Use switches to the new profile (visible in the picker)", async () => {
        await app.clickId("profile-use");
        // The list names Reviewer whichever profile is in use: only its "in use" mark proves the switch.
        const settled = /Reviewer\s+in use|could not|failed|superseded/iu;
        await app.waitFor(async () => settled.test(await app.text()), { timeoutMs: 15000 });
        const screen = await app.text();
        expect(!/could not|failed|superseded/iu.test(screen), `profile switch failed:\n${screen}`);
        expect(/Reviewer\s+in use/u.test(screen), `Use left another profile in use:\n${screen}`);
      });
      await t.step("Esc leaves the picker and the composer works", async () => {
        await app.press("Esc");
        await app.waitFor("Message SyPi", { timeoutMs: 15000 });
      });
    },
  },
  {
    id: "profiles.switch-session",
    area: "profiles",
    title:
      "After switching profile, /new works (no 'profile replay superseded') and the session answers",
    async run(t) {
      const app = await ready(t);
      await command(app, "/profile");
      await app.clickId("profile-new");
      await app.waitFor("name of the new profile");
      await app.type("Second");
      await app.press("Enter");
      // "Second" is also the typed name while the profile is still being created: wait for its editor
      await app.waitFor(/Name\s+Second/u, { timeoutMs: 15000 });
      await app.clickId("profile-use");
      await app.press("Esc");
      await app.waitFor("Message SyPi", { timeoutMs: 15000 });
      await command(app, "/new");
      await app.expectStable(undefined, { ms: 800 });
      const text = await app.text();
      expect(
        !/superseded|reconciliation|Could not/iu.test(text),
        `error after switching:\n${text}`,
      );
      await app.type("hello second");
      await app.press("Enter");
      await app.waitFor("Fake model reply.", { timeoutMs: 30000 });
    },
  },
  {
    id: "profiles.editor",
    area: "profiles",
    title:
      "The profile editor shows rules, files and sources; toggling a rule is visible and Discard reverts it",
    async run(t) {
      const app = await ready(t);
      await command(app, "/profile");
      await t.step("rules, files and sources rows are listed", async () => {
        await app.waitFor("Instructions");
        await app.waitFor("Read AGENTS.md");
        await app.waitFor("Read CLAUDE.md");
        await app.waitFor("Compaction");
      });
      await t.step(
        "changing 'Read CLAUDE.md' makes the profile dirty (Save appears active)",
        async () => {
          const before = (await app.find(/Read CLAUDE\.md\s+off/u)).length;
          expect(before === 1, "CLAUDE.md should start off");
          await app.clickId("profile-editor-row-context-rulefiles-claude-md");
          await app.press("Enter");
          await app.waitFor(/Read CLAUDE\.md\s+on/u, { timeoutMs: 10000 });
        },
      );
      await t.step("Discard edits reverts", async () => {
        await app.clickId("profile-discard");
        await app.waitFor(/Read CLAUDE\.md\s+off/u, { timeoutMs: 10000 });
      });
    },
  },
  {
    id: "profiles.transfer",
    area: "profiles",
    title: "Import file asks for a path/folder in a visible field; Portable export preview opens",
    async run(t) {
      const app = await ready(t);
      await command(app, "/profile");
      await app.waitId("profile-import");
      await t.step("Import file shows a field that shows what is typed", async () => {
        await app.clickId("profile-import");
        await app.type("/private/tmp");
        await app.waitFor("/private/tmp");
      });
      await t.step("Esc backs out to the picker", async () => {
        await app.press("Esc");
        await app.waitId("profile-export");
      });
      await t.step("Portable export preview lists what would be exported", async () => {
        await app.clickId("profile-export");
        // The preview loads from the runtime; the panel's own Export button is not proof it opened.
        await app.waitFor("Portable export preview");
      });
    },
  },
  {
    id: "profiles.starters",
    area: "profiles",
    title: "A new profile can start from a starter card that states its permission level",
    async run(t) {
      const app = await ready(t);
      await command(app, "/profile");
      await app.clickId("profile-new");
      await t.step("starter choices state their permission level", async () => {
        await app.waitFor(/Starter|starter|Start from|Template/u);
        await app.waitFor(/read[- ]only|ask|approve|permission|full access/iu);
      });
    },
  },
  {
    id: "profiles.grants",
    area: "profiles",
    title: "The profile's Permissions row opens the same grants view as /permissions",
    async run(t) {
      const app = await ready(t);
      await command(app, "/profile");
      await app.waitFor("Compaction");
      // Permissions sits below the context rows, past the bottom of the window: wheel down from a row that
      // is on screen, and wait for each step to be drawn before aiming again (the app draws a wheel step
      // some frames later, and an anchor read from the screen too early may already have scrolled out).
      for (let i = 0; i < 20 && (await app.find(/Permissions/u)).length === 0; i += 1) {
        const before = await app.text();
        await app.scroll(/Read |Largest|Warn at|Reserved/u, "down", 3);
        // The last step's queued wheel events may have drawn Permissions, at the end of the list, after the
        // check above: this step then scrolls nothing, and only Permissions shows the list is there.
        await app.waitFor(
          async () => {
            const now = await app.text();
            return now !== before || /Permissions/u.test(now);
          },
          { timeoutMs: 5000 },
        );
      }
      await app.waitFor("Permissions");
      // Each step sent three wheel events and waited for the first to draw: the rest may still be queued,
      // and a row aimed at now would have moved under the press.
      await app.expectStable();
      await app.clickId("profile-editor-row-grants");
      await t.step("effective grants of this profile are shown", async () => {
        await app.waitFor(/No permission is granted|grant|Grants|Permissions/u, { nth: 1 });
      });
      await t.step("/permissions shows the same list", async () => {
        await app.press("Esc");
        await app.press("Esc");
        await app.waitFor("Message SyPi");
        await command(app, "/permissions");
        await app.waitFor("No permission is granted");
      });
    },
  },
  {
    id: "profiles.wheelBurst",
    area: "profiles",
    title: "One fast burst of wheel events over the editor list scrolls it down to Permissions",
    async run(t) {
      const app = await ready(t);
      await command(app, "/profile");
      await app.waitFor("Compaction");
      await t.step("a burst of 60 wheel-down events reaches the end of the list", async () => {
        await app.scroll(/Read |Largest|Warn at|Reserved/u, "down", 60);
        await app.waitFor("Permissions", { timeoutMs: 5000 });
      });
    },
  },
];
