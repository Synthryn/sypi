// WALKTHROUGH.md step 14: profiles done the way a person does them: create, switch, edit, rename, delete,
// and a plugin switched off in one profile only.
import { expect } from "../lib/expect.mjs";
import { command, ready } from "./kit.js";

/** Opens /profile, makes a profile called `name` and waits for its row. */
async function createProfile(app, name) {
  await command(app, "/profile");
  await app.clickId("profile-new");
  await app.waitFor("name of the new profile");
  await app.type(name);
  await app.press("Enter");
  await app.waitId(`profile-row-${name.toLowerCase()}`, { timeoutMs: 15000 });
}

export default [
  {
    id: "walk.profiles-lifecycle",
    area: "walk",
    title:
      "14.1 /profile: create, use (the header names it), edit and save a rule, rename, delete after a confirm",
    timeoutMs: 120000,
    async run(t) {
      const app = await ready(t);
      await createProfile(app, "Other");
      await t.step("Use switches and the header names the profile", async () => {
        await app.clickId("profile-use");
        await app.waitFor("Now using Other", { timeoutMs: 15000 });
        await app.waitFor(app.size.cols >= 80 ? /Other\s+fake-model/u : /Other\s+in use/u);
      });
      await t.step("renaming and saving changes the row's name", async () => {
        await app.clickId("profile-editor-row-name");
        await app.press("Enter");
        await app.type(" two");
        await app.press("Enter");
        await app.clickId("profile-save");
        await app.waitFor("Saved Other two", { timeoutMs: 15000 });
        await app.waitId("profile-row-other-two", { timeoutMs: 10000 });
      });
      await t.step("a rule file toggled and saved stays on after reopening", async () => {
        await app.clickId("profile-editor-row-context-rulefiles-claude-md");
        await app.press("Enter");
        await app.waitFor(/Read CLAUDE\.md\s+on/u, { timeoutMs: 10000 });
        await app.waitFor("unsaved");
        await app.clickId("profile-save");
        await app.waitFor("Saved Other two", { timeoutMs: 15000 });
        await app.waitGone("unsaved", { timeoutMs: 10000 });
        await app.waitFor(/Read CLAUDE\.md\s+on/u);
      });
      await t.step(
        "the first Delete only asks, by the saved name, noting an unsaved rename",
        async () => {
          await app.clickId("profile-editor-row-name");
          await app.press("Enter");
          await app.type(" three");
          await app.press("Enter");
          await app.waitFor("unsaved");
          await app.clickId("profile-delete");
          await app.waitFor(
            async () => {
              const text = (await app.text()).replace(/\s+/gu, " ");
              return (
                text.includes("Delete Other two (") &&
                text.includes('unsaved rename to "Other two three"') &&
                text.includes("Press delete again to confirm")
              );
            },
            { timeoutMs: 10000 },
          );
          await app.waitId("profile-row-other-two");
        },
      );
      await t.step("the second Delete removes it and Default stays", async () => {
        await app.clickId("profile-delete");
        await app.waitIdGone("profile-row-other-two", { timeoutMs: 15000 });
        await app.waitId("profile-row-default");
      });
    },
  },
  {
    id: "walk.profiles-plugin",
    area: "walk",
    title:
      "14.2 A plugin switched off in one profile only stays on in the other after switching back",
    timeoutMs: 150000,
    // Turning an extension on or off applies to the project unless its scope is the profile.
    fixture: {
      plugins: ["init"],
      calm: true,
      settings: '[extensions]\nenableScope = "profile"\n',
    },
    async run(t) {
      const app = await ready(t);
      const listed = async () => {
        await command(app, "/extensions");
        await app.waitFor("Show details", { timeoutMs: 20000 });
        await app.expectStable(undefined, { ms: 800 });
      };
      await t.step("the plugin is on in Default", async () => {
        await listed();
        await app.waitFor(/init\s+v\S+\s+enabled/u);
        await app.press("Esc");
      });
      await createProfile(app, "Other");
      await app.clickId("profile-use");
      await app.waitFor("Now using Other", { timeoutMs: 15000 });
      await app.press("Esc");
      await t.step("a new profile starts without it and can turn it on and off", async () => {
        await listed();
        await app.waitFor(/init\s+v\S+\s+disabled/u);
        await app.tap("Enable");
        await app.waitFor(/init\s+v\S+\s+enabled/u, { timeoutMs: 30000 });
        await app.tap("Disable");
        await app.waitFor(/init\s+v\S+\s+disabled/u, { timeoutMs: 30000 });
        await app.press("Esc");
      });
      await t.step("back in Default it is still on", async () => {
        await command(app, "/profile");
        await app.clickId("profile-row-default");
        await app.clickId("profile-use");
        await app.waitFor("Now using Default", { timeoutMs: 15000 });
        await app.press("Esc");
        await listed();
        await app.waitFor(/init\s+v\S+\s+enabled/u);
        expect(!/init\s+v\S+\s+disabled/u.test(await app.text()), "init was switched off here too");
      });
    },
  },
];
