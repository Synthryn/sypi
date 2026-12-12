// WALKTHROUGH.md steps 15.2 and 16: the Settings sections done the way a person does them, each
// checked at the wide and the phone-portrait size.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect } from "../lib/expect.mjs";
import { command, ready } from "./kit.js";
import { scrollTo } from "./plugin-walk.mjs";
import { gotoTab, pageTo } from "./settings.mjs";

const SIZES = [
  [150, 44],
  [45, 60],
];

/** A wait on text that may wrap over lines at a narrow size: the screen's lines joined by spaces. */
const flat = (pattern) => (screen) => pattern.test(screen.text.map((l) => l.trim()).join(" "));

const openSettings = async (app) => {
  await command(app, "/settings");
  await app.waitFor("Search settings");
  await app.expectStable();
};
const closeSettings = async (app) => {
  await app.clickId("button-close");
  await app.waitId("composer-input");
};
/**
 * Searches settings for `query` and moves onto the `nth` hit (0 is the first), the one labelled
 * `query`. The page takes a while to filter a few thousand settings per key, so each step waits
 * for its proof: the field holds the whole query, then the selected row is the hit.
 */
const search = async (app, query, nth = 0) => {
  await app.clickId("settings-search");
  for (let i = 0; i < 30; i += 1) await app.press("Backspace");
  await app.type(query);
  await app.waitFor((screen) => screen.text.some((l) => l.includes(`⌕ ${query}`)), {
    timeoutMs: 15000,
  });
  for (let i = 0; i < nth; i += 1) await app.press("Down");
  await app.waitFor((screen) => screen.text.some((l) => l.trim().startsWith(`❯ ${query}`)), {
    timeoutMs: 15000,
  });
};

/** Opens the selected choice row and picks the option `steps` below the current one. */
const choose = async (app, steps) => {
  await app.press("Enter");
  await app.expectStable(undefined, { ms: 300 });
  for (let i = 0; i < steps; i += 1) await app.press("Down");
  await app.press("Enter");
};

export default [
  {
    id: "walk.settings-grants",
    area: "walk",
    title:
      "15.2 / 16.3 Grants: the scheduled-runs card switches Read only and Pre-approved with its warning; Command approval warns about approve-all",
    timeoutMs: 120000,
    async run(t) {
      const app = await ready(t);
      for (const [cols, rows] of SIZES) {
        await app.resize(cols, rows);
        await t.step(
          `${cols}x${rows}: the card starts read only and Pre-approved shows its warning`,
          async () => {
            await openSettings(app);
            await gotoTab(app, "Permissions");
            // The card is blank until the grants load; its title also reads as a value in the Text rows.
            await app.waitId("segment-scheduled-and-heartbeat-runs-read-only", {
              timeoutMs: 20000,
            });
            await scrollTo(app, "Scheduled and heartbeat runs");
            expect(!(await app.text()).includes("Warning: with"), "warning shown at rest");
            await app.tap("Pre-approved");
            await app.waitFor(flat(/Warning: with pre-approved on/u));
            await scrollTo(app, "Packages that may start");
            await scrollTo(app, "No active permissions yet");
            await scrollTo(app, "Read only");
            await app.tap("Read only");
            await app.waitGone("Warning: with", { timeoutMs: 8000 });
          },
        );
        await t.step(`${cols}x${rows}: Approve all says what it risks`, async () => {
          await app.clickId("settings-search");
          await app.type("Always ask: every command");
          await app.expectStable();
          await choose(app, 2);
          await app.waitFor("Approve all", { timeoutMs: 8000 });
          await app.waitFor(flat(/not even one that deletes/u));
          expect(!/always-ask|approve-all|auto-approve/u.test(await app.text()), "raw id shown");
          await app.clickId("settings-reset");
          await app.waitFor(/Always ask\s*$/mu, { timeoutMs: 8000 });
          await closeSettings(app);
        });
      }
    },
  },
  {
    id: "walk.settings-interface",
    area: "walk",
    title:
      "16.1 Interface: switching the find bar off and saving makes /find refuse at once; Reset and Save bring it back",
    timeoutMs: 120000,
    async run(t) {
      const app = await ready(t);
      for (const [cols, rows] of SIZES) {
        await app.resize(cols, rows);
        await t.step(`${cols}x${rows}: Find bar off and saved: /find refuses`, async () => {
          await openSettings(app);
          await gotoTab(app, "Interface");
          await app.waitFor("Find bar");
          await app.press("Enter");
          await app.waitFor("unsaved", { timeoutMs: 8000 });
          await app.clickId("settings-save");
          await app.waitFor("Saved", { timeoutMs: 8000 });
          await closeSettings(app);
          await command(app, "/find");
          await app.waitFor("The find bar is turned off", { timeoutMs: 8000 });
          await app.waitIdGone("find-input");
        });
        await t.step(`${cols}x${rows}: Reset and Save: /find is back`, async () => {
          await openSettings(app);
          await gotoTab(app, "Interface");
          await app.waitFor("Find bar");
          await app.clickId("settings-reset");
          await app.clickId("settings-save");
          await app.waitFor("Saved", { timeoutMs: 8000 });
          await closeSettings(app);
          await command(app, "/find");
          await app.waitId("find-input", { timeoutMs: 8000 });
          await app.press("Esc");
          await app.waitIdGone("find-input");
        });
      }
    },
  },
  {
    id: "walk.settings-addresses",
    area: "walk",
    title:
      "16.4 Agents > Meta addresses: Model writes and Link style change, show unsaved, save to the file and Reset takes them back",
    timeoutMs: 150000,
    async run(t) {
      const app = await ready(t);
      const toml = () => readFileSync(join(t.fixture.home, "config", "settings.toml"), "utf8");
      for (const [cols, rows] of SIZES) {
        await app.resize(cols, rows);
        await t.step(`${cols}x${rows}: both rows list their choices and save`, async () => {
          await openSettings(app);
          await search(app, "Model writes", 1);
          await choose(app, 1);
          await app.waitFor("unsaved", { timeoutMs: 8000 });
          await search(app, "Link style", 1);
          await choose(app, 1);
          await app.waitFor(flat(/accent/u), { timeoutMs: 8000 });
          await app.clickId("settings-save");
          await app.waitFor("Saved", { timeoutMs: 8000 });
          const file = toml();
          expect(/modelWrites = "allowed"/u.test(file), `Model writes not saved:\n${file}`);
          expect(/linkStyle = "accent"/u.test(file), `Link style not saved:\n${file}`);
        });
        await t.step(`${cols}x${rows}: Reset puts both back to their defaults`, async () => {
          await search(app, "Model writes", 1);
          await app.clickId("settings-reset");
          await search(app, "Link style", 1);
          await app.clickId("settings-reset");
          await app.clickId("settings-save");
          await app.waitFor("Saved", { timeoutMs: 8000 });
          const file = toml();
          expect(
            !/modelWrites = "allowed"|linkStyle = "accent"/u.test(file),
            `still set:\n${file}`,
          );
          await closeSettings(app);
        });
      }
    },
  },
  {
    id: "walk.settings-destinations",
    area: "walk",
    title:
      "16.6 Destinations: an empty form is refused, a filled one saves and lists the destination, and the token card says nothing is asked",
    timeoutMs: 150000,
    async run(t) {
      const app = await ready(t);
      // Wheels the page one notch at a time until `shown()` holds: a fixed run of notches overshoots or falls
      // short when the form above it changes height (the refusal is printed over the form).
      const scrollUntil = async (anchor, dir, shown) => {
        for (let notch = 0; notch < 20 && !(await shown()); notch += 1) {
          await app.scroll(anchor, dir, 1);
          await app.waitFor(shown, { timeoutMs: 400 }).catch(() => {});
        }
        await app.waitFor(shown, { timeoutMs: 8000 });
      };
      const onScreen = (id) => async () => Boolean((await app.waitId(id)).bounds);
      // Buttons by test id: a tap waits for the button to be wired and to hold still, not just for its text.
      const addForm = async () => {
        await app.tapId("button-add-destination");
        await app.waitFor("Destination id", { timeoutMs: 8000 });
      };
      const pressSave = async () => {
        await scrollUntil("Method: POST", "down", onScreen("button-save-destination"));
        await app.tapId("button-save-destination");
      };
      await openSettings(app);
      for (const [cols, rows] of SIZES) {
        await app.resize(cols, rows);
        await app.expectStable(undefined, { ms: 500 });
        if (cols === 150) await gotoTab(app, "Destinations");
        await t.step(`${cols}x${rows}: saving an empty form is refused with a reason`, async () => {
          await app.waitFor(cols === 150 ? "No destinations" : "Add destination");
          await addForm();
          await pressSave();
          // The refusal is printed above the form, which a phone has scrolled past to reach Save.
          await scrollUntil(
            "Method: POST",
            "up",
            async () => (await app.find("invalid destination")).length > 0,
          );
          await scrollUntil("Method: POST", "down", onScreen("button-cancel"));
          await app.tapId("button-cancel");
          await app.waitGone("Destination id", { timeoutMs: 8000 });
        });
        if (cols === 150)
          await t.step("Enter in a filled form saves; the list shows no revision", async () => {
            await addForm();
            await app.type("api");
            await app.press("Tab");
            await app.type("https://example.com/v1");
            await app.press("Enter");
            await app.waitId("button-edit-api", { timeoutMs: 15000 });
            await app.waitFor("https://example.com/v1");
            await app.waitFor("No destination asks for a token");
            expect(!/revision [0-9a-f]/iu.test(await app.text()), "revision shown");
          });
        else
          await t.step("the saved destination is still listed and editable", async () => {
            await app.waitId("button-edit-api", { timeoutMs: 8000 });
          });
      }
    },
  },
  {
    id: "walk.settings-secrets",
    area: "walk",
    title:
      "16.6 Package secrets: a pasted secret is masked, saved as stored without ever being shown, and Clear removes it",
    timeoutMs: 150000,
    fixture: { plugins: ["database"], calm: true },
    async run(t) {
      const app = await ready(t);
      await openSettings(app);
      await gotoTab(app, "Plugins");
      await pageTo(app, "Name, such as a connection");
      await t.step("paste, see it masked, save", async () => {
        await app.tap("Name, such as a connection");
        // A press moves focus at the next frame, but a key goes to the old focus at once: type only once it is there.
        const focusedIn = (prefix) => () =>
          app.inspectFrame()?.focused?.startsWith(prefix) === true;
        await app.waitFor(focusedIn("plugin-secret-name-"));
        await app.type("app");
        await app.press("Tab");
        await app.waitFor(focusedIn("plugin-secret-value-"));
        await app.type("hunter2");
        await app.waitFor("•••••••");
        expect(!(await app.text()).includes("hunter2"), "the secret is shown while typed");
        await app.tap("Save secret");
        await app.waitFor("Secret saved", { timeoutMs: 15000 });
        await app.waitFor(/app\s+stored/u);
      });
      for (const [cols, rows] of SIZES) {
        await t.step(
          `${cols}x${rows}: the secret is listed as stored and never shown`,
          async () => {
            const resized = app.size.cols !== cols;
            // "stored" alone also matches a package description ("stored originals").
            const secret = /app\s+stored/u;
            const before = await app.text();
            if (resized)
              expect(secret.test(before), "the secret was out of view before the resize");
            await app.resize(cols, rows);
            await app.expectStable(undefined, { ms: 500 });
            if (resized) {
              // A new width rewraps the list but keeps the reader's place inside the tall plugin panel
              // (SyTUI fb3867100): a panel top above the view stays above it. It is not a request to see
              // the selected setting, "Confirm removal" below the panel: the list must not scroll to it.
              const text = await app.text();
              expect(
                !before.includes("Plugin folder path"),
                "the panel top was in view before the resize",
              );
              expect(
                !text.includes("Plugin folder path"),
                "a resize moved the plugin panel back to its top",
              );
              expect(
                !text.includes("Confirm removal"),
                "a resize scrolled the list to the selected setting",
              );
            }
            await pageTo(app, secret);
            expect(!(await app.text()).includes("hunter2"), "the secret is shown after saving");
          },
        );
      }
      await t.step("Clear removes it", async () => {
        await app.tap("Clear app");
        await app.waitGone(/app\s+stored/u, { timeoutMs: 15000 });
      });
      await t.step("it never reached the settings file", () => {
        const file = readFileSync(join(t.fixture.home, "config", "settings.toml"), "utf8");
        expect(!file.includes("hunter2"), "the secret is in settings.toml");
      });
    },
  },
];
