// Models: /model, /effort, Alt+M cycling, model per role, capability icons. Provider calls go to the fake
// Anthropic of signin.mjs (two models) and the fixture's fake model.
import { mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect } from "../lib/expect.mjs";
import { idsOf } from "../lib/inspect.mjs";
import { sleep } from "../lib/session.mjs";
import { command, ready, signInAnthropic, startFakeAnthropic, textOf } from "./signin.mjs";
import { tabTo } from "./settings.mjs";

/** Launches signed in to the fake Anthropic (two models) and back on the composer. */
async function withAnthropic(t, body, { offline = false } = {}) {
  const fake = await startFakeAnthropic(t);
  try {
    const env = offline
      ? { NODE_OPTIONS: `${fake.env.NODE_OPTIONS} --import ${catalogBlocker()}` }
      : fake.env;
    const app = await ready(t, { env });
    await t.step("sign in to the fake Anthropic", async () => {
      await signInAnthropic(app);
      await app.clickId("modal-close");
      await app.waitFor("Message SyPi");
      await app.expectStable();
    });
    await body(app);
  } finally {
    fake.close();
  }
}

/** A preload that fails the public catalog fetches as if offline: turning catalogs on must not reach the internet. */
function catalogBlocker() {
  const preload = join(mkdtempSync("/private/tmp/mc-"), "preload.mjs");
  writeFileSync(
    preload,
    `const real = globalThis.fetch;
const hosts = ["models.dev", "pi.dev", "openrouter.ai"];
globalThis.fetch = (input, init) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const m = /^https:\\/\\/([^/]+)\\//.exec(url);
  return m && hosts.includes(m[1]) ? Promise.reject(new TypeError("fetch failed")) : real(input, init);
};
`,
  );
  return preload;
}

const HINT = "models-catalog-text";

const OPUS = "model-row-anthropic/claude-opus-4-6";
const SONNET = "model-row-anthropic/claude-sonnet-4-6";

/**
 * Clicks a model row (`model-row-<provider>/<model>`) and answers what follows (reasoning level, account change)
 * until the picker is gone. It reads the app's own frame, not the screen text: the text can trail the frame by a
 * redraw, so a card seen in the text may already be answered or replaced when its button is clicked.
 */
async function chooseModel(app, rowId) {
  await app.clickId(rowId);
  const shown = (id) => idsOf(app.inspectFrame()).includes(id);
  const answer = async (id) => {
    await app.clickId(id);
    await app.waitIdGone(id); // the next look must not see the card just answered
  };
  const end = Date.now() + 15000;
  while (Date.now() < end) {
    if (shown("level-row-default")) await answer("level-row-default");
    else if (shown("models-destination-confirm")) await answer("models-destination-confirm");
    else if (shown("palette-search")) await sleep(100);
    else {
      await app.expectStable(); // the screen text and the frame catch up; a card may still follow
      if (!shown("palette-search") && !shown("models-destination-confirm")) return;
    }
  }
  throw new Error("the model picker never closed");
}

async function openModels(app) {
  await command(app, "/model");
  await app.waitFor("Search models");
  await app.waitFor("Claude Opus 4.6");
  await app.expectStable();
}

export default [
  {
    id: "models.pick",
    area: "models",
    title:
      "/model lists the signed-in models; choosing one gives feedback and the header shows it; /m and /models open the same list",
    async run(t) {
      await withAnthropic(t, async (app) => {
        await t.step("/model lists both Claude models", () => openModels(app));
        // Sign-in binds the plan default, Opus (c1fdbd2be), so the pick is Sonnet: choosing the current model proves nothing.
        await t.step("choosing a model by click closes the picker", () => chooseModel(app, SONNET));
        await t.step("the choice is visible in the header", async () => {
          const header = (await app.screen()).text.slice(0, 4).join("\n");
          expect(
            /Sonnet 4\.6|sonnet-4-6/u.test(header),
            `header does not show the chosen model:\n${header}`,
          );
        });
        for (const alias of ["/m", "/models"])
          await t.step(`${alias} opens the list too`, async () => {
            await command(app, alias);
            await app.waitFor("Search models");
            await app.clickId("modal-close");
            await app.waitGone("Search models");
          });
      });
    },
  },
  {
    id: "models.effort",
    area: "models",
    title:
      "/effort and /think open a reasoning-level picker and the chosen level shows in the header model chip",
    async run(t) {
      await withAnthropic(t, async (app) => {
        await t.step("choose Sonnet 4.6 (takes reasoning levels)", async () => {
          await openModels(app);
          await chooseModel(app, SONNET);
        });
        await t.step("/effort lists levels", async () => {
          await command(app, "/effort");
          await app.waitFor(/low/u);
          await app.waitFor(/high/u);
        });
        await t.step("choosing a level shows it in the header model chip", async () => {
          await app.clickId("level-row-effort:high");
          await app.waitGone(/low/u, { timeoutMs: 10000 });
          await app.expectStable();
          const header = (await app.screen()).text.slice(0, 4).join("\n");
          expect(/\(high\)/u.test(header), `header model chip does not show the level:\n${header}`);
        });
        await t.step("/think opens the same picker", async () => {
          await command(app, "/think");
          await app.waitFor(/low/u);
        });
      });
    },
  },
  {
    id: "models.cycle",
    area: "models",
    title: "Alt+M switches to the next model and Alt+Shift+M back to the previous one",
    async run(t) {
      await withAnthropic(t, async (app) => {
        const header = async () => (await app.screen()).text.slice(0, 4).join("\n");
        await openModels(app);
        await chooseModel(app, SONNET);
        await app.expectStable();
        const before = await header();
        await t.step("Alt+M changes the model shown in the header", async () => {
          await app.press("Alt+m");
          await app.waitFor((s) => s.text.slice(0, 4).join("\n") !== before, { timeoutMs: 8000 });
        });
        await t.step("Alt+Shift+M returns to the previous one", async () => {
          const next = await header();
          await app.press("Alt+Shift+m");
          await app.waitFor((s) => s.text.slice(0, 4).join("\n") !== next, { timeoutMs: 8000 });
          await app.expectStable();
          expect(
            (await header()) === before,
            "cycling forward then back did not return to the first model",
          );
        });
      });
    },
  },
  {
    id: "models.role-pick",
    area: "models",
    title:
      "Settings > Agents: Enter on a role (Fast) opens the picker for that role and the choice shows on the row",
    async run(t) {
      await withAnthropic(t, async (app) => {
        await command(app, "/settings");
        await app.waitFor("Search settings");
        await t.step("open the Agents tab", async () => {
          await tabTo(app, "Agents");
        });
        await t.step("Enter on Fast opens the picker for it", async () => {
          await app.expectStable();
          await app.press("Enter");
          await app.waitFor(/Model for fast|Choose model/iu, { timeoutMs: 8000 });
        });
        await t.step("choosing a model binds the role", async () => {
          await app.waitFor("Claude Opus 4.6");
          await chooseModel(app, OPUS);
          // A narrow window ellipsizes the value ("Claude Opus 4…").
          const bound = /Opus 4[.…]/u;
          await app.waitFor(bound, { timeoutMs: 8000 });
          const fast = (await app.find("Fast"))[0];
          const row = (await app.screen()).text[fast.row];
          expect(bound.test(row), `Fast row does not show the model: ${row.trim()}`);
        });
      });
    },
  },
  {
    id: "models.capability-icons",
    area: "models",
    title: "Model rows show capabilities as icons: no word 'reasoning', nothing clipped",
    async run(t) {
      await withAnthropic(t, async (app) => {
        await openModels(app);
        const screen = await app.screen();
        const rows = screen.text.filter(
          (line) => /Claude (Opus|Sonnet)/u.test(line) || /claude-(opus|sonnet)/u.test(line),
        );
        await t.step("rows exist", () => expect(rows.length >= 2, "model rows missing"));
        await t.step("no word 'reasoning' and no clipped labels", async () => {
          const text = await textOf(app);
          expect(!/reasoning/iu.test(text), "the word 'reasoning' is on the model rows");
          for (const line of rows) {
            expect(
              !/…\s*│?\s*$/u.test(line.trim()) && !/\bvisi?$/u.test(line.trim()),
              `row looks clipped: ${line.trim()}`,
            );
            expect(
              !/\b(low|medium|high)( |,)+(medium|high|xhigh|max)/u.test(line),
              `effort words spelled out on the row: ${line.trim()}`,
            );
          }
        });
        await t.step("a capability icon marks the vision-capable models", async () => {
          // A narrow window puts the capabilities on the line under the name.
          const block = screen.text
            .flatMap((line, i) => (rows.includes(line) ? [line, screen.text[i + 1]] : []))
            .join("\n");
          expect(/[◉◍◆▣◧⚡✦☼👁]/u.test(block), `no capability glyph on the rows:\n${block}`);
        });
      });
    },
  },
  {
    id: "models.catalog-hint-on",
    area: "models",
    title:
      "The model picker's catalog hint: alt+l turns the public catalogs on, says so, and the hint is gone for good",
    async run(t) {
      await withAnthropic(
        t,
        async (app) => {
          await t.step("/model shows the catalog hint at its foot", async () => {
            await openModels(app);
            expect(idsOf(app.inspectFrame()).includes(HINT), "no catalog hint in the picker");
          });
          await t.step("alt+l turns the catalogs on and the hint goes", async () => {
            await app.press("Alt+l");
            await app.waitFor("Public model catalogs are on.");
            await app.waitIdGone(HINT);
            expect(idsOf(app.inspectFrame()).includes("palette-search"), "the picker closed");
          });
          await t.step("reopened, the picker has no hint", async () => {
            await app.press("Escape");
            await app.waitIdGone("palette-search");
            await openModels(app);
            expect(!idsOf(app.inspectFrame()).includes(HINT), "the hint is back after reopening");
          });
        },
        { offline: true },
      );
    },
  },
  {
    id: "models.catalog-hint-hide",
    area: "models",
    title:
      "The model picker's catalog hint: alt+q hides it, the catalogs stay off, and it stays hidden after reopening and a restart",
    async run(t) {
      await withAnthropic(
        t,
        async (app) => {
          await t.step("/model shows the catalog hint", async () => {
            await openModels(app);
            expect(idsOf(app.inspectFrame()).includes(HINT), "no catalog hint in the picker");
          });
          await t.step("alt+q hides it and keeps the picker open", async () => {
            await app.press("Alt+q");
            await app.waitIdGone(HINT);
            await app.expectStable();
            const text = (await app.screen()).text.join("\n");
            expect(!text.includes("Public model catalogs are on."), "alt+q turned the catalogs on");
            expect(idsOf(app.inspectFrame()).includes("palette-search"), "the picker closed");
          });
          await t.step("reopened, the hint stays hidden", async () => {
            await app.press("Escape");
            await app.waitIdGone("palette-search");
            await openModels(app);
            expect(!idsOf(app.inspectFrame()).includes(HINT), "the hint is back after reopening");
          });
          await t.step("after a restart the hint stays hidden", async () => {
            await app.quit();
            const again = await ready(t);
            await openModels(again);
            expect(!idsOf(again.inspectFrame()).includes(HINT), "the hint is back after a restart");
          });
        },
        { offline: true },
      );
    },
  },
  {
    id: "settings.list-editor",
    area: "settings",
    title: "Settings: Enter on an ordered list setting opens the toggle-and-reorder editor",
    async run(t) {
      const app = await ready(t);
      await command(app, "/settings");
      await app.waitFor("Search settings");
      await t.step("search the edit formats and press Enter", async () => {
        await app.type("edit formats");
        await app.expectStable();
        await app.press("Down");
        await app.press("Down");
        await app.press("Enter");
        await app.waitFor("Turn on/off", { timeoutMs: 8000 });
      });
    },
  },
];
