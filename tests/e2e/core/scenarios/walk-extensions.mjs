// WALKTHROUGH.md steps 19.1-19.4: the Extensions page, at the wide and the phone-portrait size.
import { expect } from "../lib/expect.mjs";
import { command, ready } from "./kit.js";

const SIZES = [
  [150, 44],
  [45, 60],
];

/** The page is open with both packages listed and sampled (the resources row pushes the buttons down). */
async function openPage(app) {
  await command(app, "/extensions");
  await app.waitFor("Show details", { timeoutMs: 20000 });
  await app.waitFor(/Memory \(JS\) \d+ MB\s+CPU \d+%/u, { timeoutMs: 30000 });
  await app.expectStable(undefined, { ms: 1500 });
}

export default [
  {
    id: "walk.extensions-page",
    area: "walk",
    title:
      "19.1-19.3 Extensions: compact cards with Memory and CPU and no permission text, Show details lists trust, permissions and commands, Disable and Enable need no restart, Remove asks first and takes the card away",
    timeoutMs: 170000,
    fixture: { plugins: ["init", "scheduler"], calm: true },
    async run(t) {
      const app = await ready(t);
      for (const [cols, rows] of SIZES) {
        await app.resize(cols, rows);
        await app.expectStable(undefined, { ms: 400 });
        await openPage(app);
        await t.step(`${cols}x${rows}: cards show resources, not permissions`, async () => {
          const flat = (await app.text()).replace(/\s+/gu, " ");
          expect(/init v0\.1\.0 enabled/u.test(flat), `init not listed as enabled:\n${flat}`);
          expect(/Memory \(JS\) \d+ MB CPU \d+%/u.test(flat), "no Memory/CPU on a running card");
          expect(!/Trust|Permissions|state\.read/u.test(flat), "permission text on the list");
        });
        await t.step(
          `${cols}x${rows}: Show details shows trust, permissions and commands`,
          async () => {
            await app.clickId("extension-info-scheduler");
            await app.waitFor("Commands");
            await app.waitFor("Permissions");
            await app.clickId("extension-info-scheduler");
            await app.waitGone("Commands");
          },
        );
        await t.step(`${cols}x${rows}: Disable and Enable`, async () => {
          await app.clickId("extension-toggle-scheduler");
          await app.waitFor(/scheduler\s+v0\.1\.0\s+disabled/u, { timeoutMs: 20000 });
          // The card can show the new state before the switch returns; the button stays busy until it does.
          await app.waitGone("Working…", { timeoutMs: 20000 });
          await app.expectStable(undefined, { ms: 800 });
          await app.clickId("extension-toggle-scheduler");
          await app.waitFor(/scheduler\s+v0\.1\.0\s+enabled/u, { timeoutMs: 20000 });
          await app.waitFor(/Memory \(JS\) \d+/u, { timeoutMs: 20000 });
        });
        if (cols < 80) {
          await t.step("45x60: Cancel keeps a package, Yes removes it", async () => {
            await app.expectStable(undefined, { ms: 800 });
            await app.clickId("extension-remove-init");
            await app.waitFor("Remove init for good?");
            await app.clickId("extension-cancel-init");
            await app.waitGone("Remove init for good?");
            await app.clickId("extension-remove-init");
            await app.clickId("extension-remove-yes-init");
            await app.waitGone(/init\s+v0\.1\.0\s+enabled/u, { timeoutMs: 20000 });
          });
        }
        await app.press("Esc");
        await app.expectStable(undefined, { ms: 400 });
      }
    },
  },
  {
    id: "walk.extensions-bundles",
    area: "walk",
    title:
      "19.4 Bundles: each card says how many plugins it adds and its Review button lists which, choosing one offers Review for exactly those, choosing it again withdraws the offer",
    timeoutMs: 120000,
    async run(t) {
      const app = await ready(t);
      for (const [cols, rows] of SIZES) {
        await app.resize(cols, rows);
        await app.expectStable(undefined, { ms: 400 });
        await command(app, "/extensions");
        await app.waitFor("Bundles", { timeoutMs: 20000 });
        await app.clickId("extensions-tab-bundles");
        await t.step(`${cols}x${rows}: the card lists its plugins`, async () => {
          await app.waitId("bundle-card-web");
          const flat = (await app.text()).replace(/\s+/gu, " ");
          expect(/Web .*6 plugins/u.test(flat), `no count:\n${flat}`);
          expect(!/search-fetch/u.test(flat), "the plugins show before Review is tapped");
          await app.clickId("bundle-plugins-web");
          await app.waitFor(/search-fetch, browser/u);
          await app.clickId("bundle-plugins-web");
          await app.waitGone(/search-fetch, browser/u);
        });
        await t.step(
          `${cols}x${rows}: choosing offers Review, choosing again withdraws it`,
          async () => {
            await app.clickId("bundle-card-web");
            await app.waitFor(/Review 6 plugins/u);
            await app.clickId("bundle-card-web");
            await app.waitGone(/Review 6 plugins/u);
          },
        );
        await app.press("Esc");
        await app.expectStable(undefined, { ms: 400 });
      }
    },
  },
];
