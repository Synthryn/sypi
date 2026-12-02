// The plugin host as core ships it: the Extensions page as manager, and what a locally installed
// package gets from the host (views, status, credential prompts, secrets). Packages come from this repo's plugins/.
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect } from "../lib/expect.mjs";

const pluginDir = (name) => fileURLToPath(new URL(`../../plugins/${name}`, import.meta.url));

async function ready(t, opts) {
  const app = t.launch(opts);
  await app.waitFor("Message SyPi", { timeoutMs: 30000 });
  return app;
}

async function slash(app, command) {
  await app.type(command);
  await app.waitFor(command);
  await app.expectStable(undefined, { ms: 300 });
  await app.press("Enter");
}

/** /extensions, landing on the Extensions tab (it sometimes opens on Bundles: noted, then switched). */
async function openExtensions(app, t) {
  await slash(app, "/extensions");
  await app.waitFor(/Path to an extension folder|Tap the kinds of work you do\./u);
  if ((await app.find("Tap the kinds of work you do.")).length > 0) {
    t.note("/extensions opened on the Bundles tab instead of Extensions");
    const tabs = await app.locate("Bundles");
    await app.click({ text: "Extensions", row: tabs.row });
    // A click on the tab should be enough; fall back to the keyboard so the rest is still exercised.
    for (const key of ["Left", "Shift+Tab", "Up"])
      if ((await app.find("Path to an extension folder")).length === 0) {
        t.note(`clicking the Extensions tab did not switch to it; pressed ${key}`);
        await app.press(key);
        await app.expectStable(undefined, { ms: 300 });
      }
  }
  await app.waitFor("Path to an extension folder");
}

/**
 * Types a folder into the path field. A click should focus it; when it does not (a product bug, see
 * plugin-host.path-click-focus) Tab moves there so the rest of the flow is still exercised.
 */
async function typePath(app, dir) {
  const label = "Path to an extension folder";
  await app.click(label);
  for (let i = 0; i < 8 && !(await app.cursorOn(label, { row: true })); i += 1) {
    await app.press("Tab");
    await app.expectStable(undefined, { ms: 150 });
  }
  expect(await app.cursorOn(label, { row: true }), "no way to focus the path field");
  await app.type(dir);
  await app.waitFor(dir.slice(-12), { timeoutMs: 5000 });
}

/** Extensions page -> path field -> Review -> Install. Leaves the page open with the package listed. */
async function installLocal(app, t, name) {
  const dir = pluginDir(name);
  expect(existsSync(`${dir}/sypi-plugin.json`), `test package ${dir} is missing`);
  await openExtensions(app, t);
  await typePath(app, dir);
  await app.press("Enter");
  await app.waitFor("Cancel", { timeoutMs: 20000 });
  await app.click({ text: "Install", last: true });
  await app.waitFor(/enabled/u, { timeoutMs: 40000 });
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
      await app.waitFor("No extensions installed.");
      await app.waitFor("Path to an extension folder");
      await app.waitFor("Available");
      await t.step("the Bundles tab opens and comes back", async () => {
        await app.click("Bundles");
        await app.waitFor("Tap the kinds of work you do.");
        const tabs = await app.locate("Bundles");
        await app.click({ text: "Extensions", row: tabs.row });
        await app.waitFor("No extensions installed.");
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
      await app.waitFor("Path to an extension folder");
      await app.click("Path to an extension folder");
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
        await typePath(app, pluginDir("cost-guard"));
        await app.press("Enter");
        await app.waitFor("Cancel", { timeoutMs: 20000 });
        await app.waitFor("Permissions");
        await app.waitFor("Files");
        await app.click({ text: "Install", last: true });
      });
      await t.step("it is listed as enabled", async () => {
        await app.waitFor(/cost-guard\s+v0\.1\.0\s+enabled/u, { timeoutMs: 40000 });
        await app.waitGone("No extensions installed.");
      });
      await t.step("Disable turns it off", async () => {
        await app.click("Disable");
        await app.waitFor(/cost-guard\s+v0\.1\.0\s+disabled/u, { timeoutMs: 20000 });
      });
      await t.step("Enable turns it back on", async () => {
        await app.click("Enable");
        await app.waitFor(/cost-guard\s+v0\.1\.0\s+enabled/u, { timeoutMs: 20000 });
      });
      await t.step("remove takes it off the list", async () => {
        await app.click("⌫");
        // A confirmation may ask first.
        const confirm = await app
          .waitFor(/^\s*(Remove|Confirm)\b/u, { timeoutMs: 3000 })
          .catch(() => undefined);
        if (confirm) await app.click({ text: /Remove|Confirm/u, last: true });
        await app.waitFor("No extensions installed.", { timeoutMs: 20000 });
      });
    },
  },
  {
    id: "plugin-host.views",
    area: "plugin-host",
    title:
      "A plugin's command opens a view the host renders (cost-guard's /budget), and Esc closes it",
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
      await t.step("Esc closes it", async () => {
        await app.press("Esc");
        await app.waitFor("Message SyPi");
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
      await t.step("running plugin reports memory use", () => app.waitFor(/Memory \d+/u));
      await t.step("disabled plugin says not running", async () => {
        await app.click("Disable");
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
        await app.click({ text: "Details", nth: 0 });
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
