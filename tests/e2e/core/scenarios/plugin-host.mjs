// The plugin host as core ships it: the Extensions page as manager, and what a locally installed
// package gets from the host (views, status, credential prompts, secrets). Packages come from this repo's plugins/.
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect } from "../lib/expect.mjs";
import { ensurePacked } from "../lib/plugin-pack.mjs";
import { installed } from "./kit.js";

export async function pluginDir(name) {
  const dir = fileURLToPath(new URL(`../../../../plugins/${name}`, import.meta.url));
  await ensurePacked(dir);
  return dir;
}

export async function ready(t, opts) {
  const app = t.launch(opts);
  await app.waitFor("Message SyPi", { timeoutMs: 30000 });
  return app;
}

export async function slash(app, command) {
  await app.type(command);
  await app.waitFor(command);
  await app.expectStable(undefined, { ms: 300 });
  await app.press("Enter");
}

/** /extensions, landing on the Extensions tab (it sometimes opens on Bundles: noted, then switched). */
export async function openExtensions(app, t) {
  await slash(app, "/extensions");
  await app.waitFor(/Plugin folder path|Tap the kinds of work you do\./u);
  if ((await app.find("Tap the kinds of work you do.")).length > 0) {
    t.note("/extensions opened on the Bundles tab instead of Extensions");
    await app.clickId("extensions-tab-extensions");
    // A click on the tab should be enough; fall back to the keyboard so the rest is still exercised.
    for (const key of ["Left", "Shift+Tab", "Up"])
      if ((await app.find("Plugin folder path")).length === 0) {
        t.note(`clicking the Extensions tab did not switch to it; pressed ${key}`);
        await app.press(key);
        await app.expectStable(undefined, { ms: 300 });
      }
  }
  await app.waitFor("Plugin folder path");
}

/**
 * Types a folder into the path field after a click on it (plugin-host.path-click-focus covers the click
 * itself). Sheet fields show no terminal cursor, so the typed text is the evidence the field has the focus.
 */
export async function typePath(app, dir) {
  await app.clickId("extensions-path");
  // Typed keys land in the focused control: a path typed with the field unfocused (or the sheet gone) would go to the composer.
  await app.expectFocused("extensions-path");
  await app.type(dir);
  // The default wait: under load the path field shows typed text 2-3x later than the composer, past 5 s at times.
  await app.waitFor(dir.slice(0, 12));
}

/**
 * Presses Install on the open review and waits until the install is done. The list shows the package as
 * soon as it contributes, but the review sheet stays up until the reply: a click or Escape before then
 * lands on the review (or on the scrim of a sheet that is still being laid out), not on the page beneath it.
 */
export async function confirmInstall(app) {
  await app.clickId("extension-review-confirm");
  await app.waitIdGone("extension-review-confirm", { timeoutMs: 40000 });
}

/** Extensions page -> path field -> Review -> Install. Leaves the page open with the package listed. */
async function installLocal(app, t, name) {
  const dir = await pluginDir(name);
  expect(existsSync(`${dir}/sypi-plugin.json`), `test package ${dir} is missing`);
  await openExtensions(app, t);
  await typePath(app, dir);
  await app.press("Enter");
  await app.waitFor("Cancel", { timeoutMs: 20000 });
  await confirmInstall(app);
  await installed(app);
}

export default [
  {
    id: "plugin-host.manager-empty",
    area: "plugin-host",
    title:
      "With no plugins the Extensions page says none are installed and still offers Review and the catalog",
    async run(t) {
      const app = await ready(t);
      await slash(app, "/extensions");
      await app.waitFor("Installed");
      await app.waitFor("No plugins installed.");
      await app.waitFor("Plugin folder path");
      await app.waitFor("Available");
      await t.step("the Bundles tab opens and comes back", async () => {
        await app.clickId("extensions-tab-bundles");
        await app.waitFor("Tap the kinds of work you do.");
        await app.clickId("extensions-tab-extensions");
        await app.waitFor("No plugins installed.");
      });
    },
  },
  {
    id: "plugin-host.path-click-focus",
    area: "plugin-host",
    title:
      "Clicking the extension path field focuses it (the cursor is in it and typing lands there)",
    async run(t) {
      const app = await ready(t);
      await slash(app, "/extensions");
      await app.waitFor("Plugin folder path");
      await app.clickId("extensions-path");
      await app.type("zq");
      await t.step("typed letters appear in the field", async () => {
        await app.waitFor(/❯\s*zq/u, { timeoutMs: 3000 });
      });
      await t.step("the tab did not change", () => app.waitGone("Tap the kinds of work you do."));
    },
  },
  {
    id: "plugin-host.manager-lifecycle",
    area: "plugin-host",
    title: "Review and install a local package, disable it, enable it, remove it",
    timeoutMs: 150000,
    async run(t) {
      const app = await ready(t);
      await t.step("review shows trust, permissions and files, then Install", async () => {
        await openExtensions(app, t);
        await typePath(app, await pluginDir("cost-guard"));
        await app.press("Enter");
        await app.waitFor("Cancel", { timeoutMs: 20000 });
        await app.waitFor("Permissions");
        await app.waitFor("Files");
        await app.clickId("extension-review-confirm");
      });
      await t.step("it is listed as enabled", async () => {
        await app.waitFor(/cost-guard\s+v0\.1\.0\s+enabled/u, { timeoutMs: 40000 });
        await installed(app);
        await app.waitGone("No plugins installed.");
      });
      await t.step(
        "Details shows what it runs, its trust, its commands, and folds away",
        async () => {
          await app.clickId(await app.waitIdPrefix("extension-info-"));
          await app.waitFor("Trust");
          await app.waitFor("Commands");
          await app.waitFor("/budget");
          await app.clickId(await app.waitIdPrefix("extension-info-"));
          await app.waitGone("Commands");
        },
      );
      await t.step("Disable turns it off", async () => {
        // The resources row appears under the name once sampled and pushes the buttons down.
        await app.waitFor(/Memory \(JS\) \d+/u, { timeoutMs: 20000 });
        await app.expectStable(undefined, { ms: 600 }); // a click on a button that is still moving is lost
        await app.clickId(await app.waitIdPrefix("extension-toggle-"));
        await app.waitFor(/cost-guard\s+v0\.1\.0\s+disabled/u, { timeoutMs: 20000 });
      });
      await t.step("Enable turns it back on", async () => {
        await app.expectStable(undefined, { ms: 600 }); // the card re-flows once it stops (a click on a moving button is lost)
        await app.clickId(await app.waitIdPrefix("extension-toggle-"));
        await app.waitFor(/cost-guard\s+v0\.1\.0\s+enabled/u, { timeoutMs: 20000 });
      });
      await t.step("remove takes it off the list", async () => {
        // The card grows a resources row after it is enabled and pushes the buttons down.
        await app.waitFor(/Memory \(JS\) \d+/u, { timeoutMs: 20000 });
        await app.expectStable(undefined, { ms: 600 }); // a click on a button that is still moving is lost
        await app.clickId(await app.waitIdPrefix("extension-remove-"));
        // extensions.confirmRemove is on by default: "Yes, remove" keeps the package data, the purge choice asks again.
        await app.clickId(await app.waitIdPrefix("extension-remove-yes-"));
        await app.waitFor("No plugins installed.", { timeoutMs: 20000 });
      });
    },
  },
  {
    id: "plugin-host.new-card-in-view",
    area: "plugin-host",
    title:
      "On a short screen the card of a package just installed scrolls into view, and cards stay compact",
    timeoutMs: 170000,
    async run(t) {
      const app = await ready(t);
      await app.resize(45, 40);
      await openExtensions(app, t);
      for (const name of ["cost-guard", "voice", "goal"]) {
        await typePath(app, await pluginDir(name));
        await app.press("Enter");
        await app.waitFor("Cancel", { timeoutMs: 20000 });
        await app.clickId("extension-review-confirm");
        // Visible on screen, not merely installed: the page followed it.
        await app.waitFor(new RegExp(`${name}\\s+v\\S+\\s+enabled`, "u"), { timeoutMs: 60000 });
      }
      await t.step("the page scrolled past the path field to the new card", async () => {
        await app.waitGone("Plugin folder path");
      });
    },
  },
  {
    id: "plugin-host.voice-hush",
    area: "plugin-host",
    title:
      "/hush answers in the voice panel, and text typed right after Enter is not swallowed by the command",
    timeoutMs: 150000,
    async run(t) {
      const app = await ready(t);
      await installLocal(app, t, "voice");
      await app.press("Esc");
      await app.waitFor("Message SyPi");
      // A panel needs a session to show in.
      await app.type("hello");
      await app.press("Enter");
      await app.waitFor("Fake model reply.", { timeoutMs: 30000 });
      await app.type("/hush");
      await app.waitFor("/hush");
      await app.expectStable(undefined, { ms: 300 });
      await app.press("Enter");
      await app.type("zz");
      await app.waitFor("Nothing was being spoken.", { timeoutMs: 20000 });
      await t.step("the composer holds only the next text", async () => {
        await app.waitFor(/zz/u);
        expect(
          !/hushzz|\/hush/u.test(await app.text()),
          "the command text was not cleared on submit",
        );
      });
    },
  },
  {
    id: "plugin-host.relaunch",
    area: "plugin-host",
    title:
      "Quitting the client with a plugin running leaves no stray process but its runtime and host, and a relaunch finds the plugin still on",
    timeoutMs: 150000,
    async run(t) {
      const app = await ready(t);
      await installLocal(app, t, "cost-guard");
      await app.waitFor(/Memory \(JS\) \d+/u);
      const quit = await t.step("Ctrl+C exits", () => app.quit());
      expect(quit.runtimeLingers, "the runtime should outlive its client");
      const again = t.launch();
      await again.waitFor("Message SyPi", { timeoutMs: 30000 });
      await t.step("the plugin's command still works", async () => {
        await slash(again, "/budget");
        await again.waitFor("Remaining budget", { timeoutMs: 15000 });
      });
    },
  },
  {
    id: "plugin-host.toggle-after-new-session",
    area: "plugin-host",
    title:
      "With single-writer plugins installed and an earlier session left behind, the Extensions page can still disable and re-enable one",
    timeoutMs: 240000,
    async run(t) {
      const app = await ready(t);
      await installLocal(app, t, "api-mock");
      await t.step("a second single-writer package installs from the same page", async () => {
        await typePath(app, await pluginDir("openapi"));
        await app.press("Enter");
        await app.waitFor("Cancel", { timeoutMs: 20000 });
        await app.clickId("extension-review-confirm");
        await app.waitFor(/openapi\s+v\S+\s+enabled/u, { timeoutMs: 60000 });
      });
      await app.press("Esc");
      await app.waitFor("Message SyPi");
      await t.step("a new session leaves the first one without plugin hosts", async () => {
        await slash(app, "/new");
        // The command's text is gone the moment it is sent, so the empty composer says nothing about the switch.
        await app.expectStable(undefined, { ms: 800 });
        await app.waitFor("Message SyPi");
      });
      await t.step("Disable succeeds without a reconciliation error", async () => {
        await openExtensions(app, t);
        await app.clickId("extension-toggle-api-mock");
        await app.waitFor(/api-mock\s+v\S+\s+disabled/u, { timeoutMs: 60000 });
        expect(!/reconciliation failed/iu.test(await app.text()), "disable reported a failure");
      });
      await t.step("Enable turns it back on", async () => {
        await app.expectStable(undefined, { ms: 600 }); // the card re-flows once it stops (a click on a moving button is lost)
        // The chip reads "disabled" before the switch has settled; the button says "Enable" only once it has, and a press before is ignored.
        await app.waitFor("Enable");
        await app.clickId("extension-toggle-api-mock");
        await app.waitFor(/api-mock\s+v\S+\s+enabled/u, { timeoutMs: 60000 });
        expect(!/reconciliation failed/iu.test(await app.text()), "enable reported a failure");
      });
    },
  },
  {
    id: "plugin-host.views",
    area: "plugin-host",
    title:
      "A plugin's command opens a view the host renders (cost-guard's /budget); its close button removes it and the command brings it back",
    timeoutMs: 150000,
    async run(t) {
      const app = await ready(t);
      await installLocal(app, t, "cost-guard");
      await app.press("Esc");
      await app.waitFor("Message SyPi");
      await t.step("/budget opens the plugin's panel", async () => {
        await slash(app, "/budget");
        await app.waitFor(/budget|spend/iu, { timeoutMs: 15000 });
        const text = await app.text();
        expect(!/could not|failed|unavailable/iu.test(text), `the plugin view failed:\n${text}`);
      });
      await t.step("the close button removes the panel", async () => {
        await app.clickId(await app.waitIdPrefix("plugin-panel-close-"));
        await app.waitGone("Remaining budget");
      });
      await t.step("running the command again shows it again", async () => {
        await app.clickId("composer-input");
        await slash(app, "/budget");
        await app.waitFor("Remaining budget", { timeoutMs: 15000 });
      });
      await t.step("Escape in the composer closes the panel and typing carries on", async () => {
        await app.expectStable(undefined, { ms: 500 });
        await app.press("Esc");
        await app.waitGone("Remaining budget");
        await app.type("still typing");
        await app.waitFor("still typing");
      });
    },
  },
  {
    id: "plugin-host.command-failure",
    area: "plugin-host",
    title:
      "A plugin command the runtime accepted and the package then refused says so on screen (a toast naming the package), instead of doing nothing",
    timeoutMs: 150000,
    async run(t) {
      const app = await ready(t);
      await installLocal(app, t, "plan");
      await app.press("Esc");
      await app.waitFor("Message SyPi");
      await slash(app, "/plan-review");
      await t.step("the refusal is shown with the package's own words", async () => {
        // A narrow toast wraps the message after "did not", beside its close button.
        await app.waitFor("plan-review did not", { timeoutMs: 15000 });
        await app.waitFor(/Use \/plan-review/u);
      });
    },
  },
  {
    id: "plugin-host.panels-stack",
    area: "plugin-host",
    title:
      "With the Plan, Subagents and Goal panels open together, Escape in the composer closes them one at a time, newest first, until none is left",
    timeoutMs: 170000,
    async run(t) {
      const app = await ready(t);
      await installLocal(app, t, "goal");
      for (const name of ["plan", "subagents"]) {
        await typePath(app, await pluginDir(name));
        await app.press("Enter");
        await app.waitFor("Cancel", { timeoutMs: 20000 });
        await confirmInstall(app);
        await app.waitIdPrefix(`extension-toggle-${name}`);
      }
      await app.press("Esc");
      await app.waitFor("Message SyPi");
      await t.step("all three panels are open", async () => {
        // Each command clears the composer when it finishes: the next one starts after its panel is up.
        for (const [command, shown] of [
          ["/goal", "Start one with /goal"],
          ["/plan", "Plan mode is on"],
          ["/delegate", "▸ Subagents"],
        ]) {
          await slash(app, command);
          await app.waitFor(shown, { timeoutMs: 15000 });
          await app.expectStable(undefined, { ms: 400 });
        }
      });
      await t.step(
        "Escape from a control beside the composer closes the newest panel",
        async () => {
          await app.expectStable(undefined, { ms: 500 });
          await app.press("Tab");
          await app.press("Tab");
          await app.waitFor(() => app.inspectFrame()?.focused !== "composer-input");
          // A focused control's tooltip takes the first Escape where it shows one.
          for (let tries = 0; tries < 2 && (await app.find("▸ Subagents")).length > 0; tries++) {
            await app.press("Esc");
            await app.expectStable(undefined, { ms: 300 });
          }
          await app.waitGone("▸ Subagents");
        },
      );
      await t.step("Escape closes the next newest panel each time", async () => {
        await app.press("Esc");
        await app.waitGone("Plan mode is on");
        await app.press("Esc");
        await app.waitGone("Start one with /goal");
      });
      await t.step("a further Escape changes nothing and typing carries on", async () => {
        // The Kitty form of Escape: a legacy lone ESC followed at once by text (a starved client reads both
        // together) is Alt+<first letter>, which no terminal can tell from the user's keys.
        await app.type("\x1b[27u");
        await app.type("still typing");
        await app.waitFor("still typing");
      });
    },
  },
  {
    id: "plugin-host.status",
    area: "plugin-host",
    title:
      "An enabled plugin shows its health in the Extensions page and a disabled one says it is not running",
    timeoutMs: 150000,
    async run(t) {
      const app = await ready(t);
      await installLocal(app, t, "cost-guard");
      await t.step("running plugin reports memory use", () => app.waitFor(/Memory \(JS\) \d+/u));
      await t.step("disabled plugin says not running", async () => {
        await app.clickId(await app.waitIdPrefix("extension-toggle-"));
        await app.waitFor("not running", { timeoutMs: 20000 });
      });
    },
  },
  {
    id: "plugin-host.credentials",
    area: "plugin-host",
    title: "A plugin that needs an account asks for it through a host prompt (Slack's /slack)",
    timeoutMs: 150000,
    async run(t) {
      const app = await ready(t);
      await installLocal(app, t, "slack");
      await app.press("Esc");
      await app.waitFor("Message SyPi");
      await slash(app, "/slack");
      await t.step("a credential prompt (not a crash, not a model message) appears", async () => {
        await app.waitFor(/token|credential|sign in|connect|set up/iu, { timeoutMs: 15000 });
        expect(!t.fixture.model.log().includes("/slack"), "/slack was sent to the model");
      });
    },
  },
  {
    id: "plugin-host.secrets",
    area: "plugin-host",
    title: "A plugin's secret setting is entered in the host and shown masked",
    timeoutMs: 150000,
    async run(t) {
      const app = await ready(t);
      await installLocal(app, t, "slack");
      await t.step("Details lists a secret setting", async () => {
        await app.clickId(await app.waitIdPrefix("extension-info-"));
        await app.waitFor(/token|secret|credential/iu, { timeoutMs: 10000 });
      });
      await t.step("typed secret is masked", async () => {
        await app.type("xoxb-super-secret-value");
        await app.expectStable(undefined, { ms: 400 });
        expect(
          !(await app.text()).includes("xoxb-super-secret-value"),
          "the secret is shown in clear text",
        );
      });
    },
  },
  {
    id: "plugin-host.no-suppressed-noise",
    area: "plugin-host",
    title:
      "No 'Suppressed:' diagnostic shows in any frame while launching, searching the palette and installing a plugin",
    timeoutMs: 150000,
    async run(t) {
      const app = await ready(t);
      await app.expectNever(/Suppressed/iu, async () => {
        await slash(app, "/inbox");
        await app.waitFor("Search notifications");
        await app.press("Esc");
        await app.waitFor("Message SyPi");
        await installLocal(app, t, "cost-guard");
        await app.press("Esc");
        await app.waitFor("Message SyPi");
      });
    },
  },
];
