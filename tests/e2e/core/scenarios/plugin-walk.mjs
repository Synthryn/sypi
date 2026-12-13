// Walks plugin panels as a person would, at desktop and phone size: what each shows before it is set up.
import { ready, command } from "./kit.js";
import { expect } from "../lib/expect.mjs";

/** @type {[number, number][]} */
const SIZES = [
  [150, 44],
  [45, 60],
];
const BAD =
  /undefined|NaN|\[object Object\]|TypeError|ENOENT|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}/u;

/** Plugin, slash command, words its panel shows, words it must not, and what its Connect button opens. */
/** @type {[string, string, RegExp[], RegExp[], RegExp?][]} */
const WALKS = [
  ["jira", "jira", [/Connect Jira/u, /Connect/u], [], /Connect an HTTP API/u],
  ["otel", "otel", [/not connected/u, /⌁ Connect/u], [], /Connect an HTTP API/u],
  ["slack", "slack", [/Connect Slack/u, /⌁ Connect/u], [], /Connect an HTTP API/u],
  ["discord", "discord", [/Connect Discord/u, /⌁ Connect/u], [], /Connect an HTTP API/u],
  ["notion", "notion", [/Connect Notion/u, /⌁ Connect/u], [], /Connect an HTTP API/u],
  [
    "database",
    "db",
    [/No database is connected/u, /Settings\s+→\s+Plugins\s+→\s+Package\s+settings/u],
    [],
  ],
  ["heartbeat", "heartbeat", [/Every 30 min/u, /Start/u, /Run now/u], []],
  ["linear", "linear", [/Connect Linear/u], []],
  ["github", "pr", [/GitHub is not connected/u, /Connect/u], [/`/u], /Connect a Git API/u],
  ["notifications", "notifications", [/Preferences \(JSON\)/u], [/profileId/u]],
  ["shell-hooks", "hooks", [/No hooks yet/u, /Package settings/u], []],
  ["debugger", "debug", [/Nothing is being debugged/u], [/debug\.breakpoints/u]],
];

const WALK_FORMS = [];

const WALK_PANELS = WALKS.map(([id, name, shows, hides, sheet]) => ({
  id: `plugin-walk.${id}`,
  area: "plugin-walk",
  title: `/${name} opens a clear panel before ${id} is set up, at 150x44 and 45x60`,
  timeoutMs: 120000,
  fixture: { plugins: [id], calm: true },
  async run(t) {
    const app = await ready(t, { cols: 150, rows: 44 });
    for (const [cols, rows] of SIZES) {
      await t.step(`${String(cols)}x${String(rows)}`, async () => {
        await app.resize(cols, rows);
        await app.expectStable(undefined, { ms: 400 });
        await command(app, `/${name}`);
        await app.waitFor(shows[0], { timeoutMs: 20000 });
        await app.expectStable(undefined, { ms: 1200 });
        const text = (await app.screen()).text.join("\n");
        for (const re of shows)
          expect(re.test(text), `${id} at ${String(cols)}: missing ${String(re)}`);
        for (const re of hides.concat([BAD]))
          expect(!re.test(text), `${id} at ${String(cols)}: shows ${String(re)}\n${text}`);
        if (sheet) {
          await app.tap(/⌁ Connect/u);
          await app.waitFor(sheet, { timeoutMs: 10000 });
          await app.press("Esc");
          await app.expectStable(undefined, { ms: 400 });
        }
        await app.press("Esc");
        await app.expectStable(undefined, { ms: 400 });
      });
    }
  },
}));

/**
 * Plugin, form heading, a text or number field (its empty-field hint, and what is typed) to change in
 * Settings > Package settings. The hint is what the field shows before it holds a value.
 */
/** @type {[string, string, string, string][]} */
const FORMS = [
  ["codemode", "Code mode settings", "default 60", "90"],
  ["code-intelligence", "Code intelligence settings", "default 50", "20"],
  ["voice", "Voice settings", "default auto", "en-US"],
  ["otel", "OpenTelemetry export settings", "default sypi", "walk-svc"],
  ["heartbeat", "Heartbeat settings", "Active hours", "09:00-18:00"],
  ["github", "GitHub settings", "Default repository", "acme/demo"],
  ["jira", "Jira settings", "Default project", "ENG"],
  ["notion", "Notion settings", "default 10", "15"],
  ["slack", "Slack settings", "Slack members who may message the app", "U01ABCDEF"],
  ["discord", "Discord settings", "Discord users who may message the bot", "123456789"],
  ["database", "Database settings", "default 50", "75"],
];

/** Opens Settings on the Plugins tab (a narrow window has a stepper instead of the tab list and reopens on the last tab). */
export async function pluginsTab(app, cols) {
  await command(app, "/settings");
  await app.waitFor("Search settings");
  await app.expectStable();
  if (cols >= 100) await app.clickId("settings-tab-plugins");
  else
    for (let i = 0; i < 18 && (await app.find(/Plugins\s+\d+\/\d+/u)).length === 0; i += 1) {
      await app.clickId("settings-tab-next");
      await app.expectStable(undefined, { ms: 200 });
    }
  await app.expectStable(undefined, { ms: 600 });
}

/** The row of a text field showing `value` (its hint before anything is saved); a number must end there. */
const fieldRow = (value) =>
  new RegExp(`❯ ${value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")}(?!\\d)`, "u");

/**
 * Pages up, then down, until `target` is on screen (the tab opens where it was left). A section
 * the runtime fills in (package forms after a restart) can appear behind a finished sweep, so
 * a second sweep looks again. Each page key is waited for: a busy app takes the next ones late
 * and would carry the view past the target after it was seen. A key that moves nothing is the end.
 */
export async function scrollTo(app, target) {
  const text = async () => (await app.screen()).text.join("\n");
  for (let sweep = 0; sweep < 2; sweep += 1)
    for (const key of ["PageUp", "PageDown"])
      for (let i = 0; i < 40; i += 1) {
        if ((await app.find(target)).length > 0) return;
        const before = await text();
        await app.press(key);
        let moved = false;
        for (let wait = 0; wait < 30 && !moved; wait += 1) {
          await new Promise((done) => setTimeout(done, 100));
          moved = (await text()) !== before;
        }
        if (!moved) break;
        await app.expectStable(undefined, { ms: 200 });
      }
  await app.waitFor(target, { timeoutMs: 1000 });
}

for (const [id, heading, hint, typed] of FORMS) {
  WALK_FORMS.push({
    id: `plugin-walk.settings-${id}`,
    area: "plugin-walk",
    title: `${id}: its card opens Details, its Package settings form saves a change and shows it again, at 150x44 and 45x60`,
    timeoutMs: 150000,
    fixture: { plugins: [id], calm: true },
    async run(t) {
      const app = await ready(t, { cols: 150, rows: 44 });
      let shown = hint; // after the first size the field shows what that size saved
      for (const [cols, rows] of SIZES) {
        await t.step(`${String(cols)}x${String(rows)}`, async () => {
          await app.resize(cols, rows);
          await app.expectStable(undefined, { ms: 400 });
          await command(app, "/extensions");
          await app.waitFor("Show details", { timeoutMs: 20000 });
          await app.waitFor(/Memory \(JS\) \d/u, { timeoutMs: 30000 }); // the card's memory and CPU figures arrive and move the buttons
          await app.expectStable(undefined, { ms: 1500 });
          await app.clickId(await app.waitIdPrefix("extension-info-"));
          await app.waitFor("Trust");
          await app.waitFor("Permissions");
          const details = (await app.screen()).text.join("\n");
          expect(!BAD.test(details), `${id} details at ${String(cols)}:\n${details}`);
          await app.press("Esc");
          await app.press("Esc");
          await pluginsTab(app, cols);
          await scrollTo(app, heading);
          await scrollTo(app, fieldRow(shown));
          await app.click(fieldRow(shown));
          // the first size already saved a value; Backspace in an empty field would leave it
          if (shown !== hint) for (let i = 0; i < 24; i += 1) await app.press("Backspace");
          await app.type(typed);
          await scrollTo(app, fieldRow(typed)); // typing may move the view
          await app.press("Enter"); // a text field saves its form, as the Save settings button does
          await app.expectStable(undefined, { ms: 1500 });
          await app.clickId("button-close");
          await app.expectStable(undefined, { ms: 400 });
          shown = typed;
        });
      }
      await t.step("the saved value is still there after a restart", async () => {
        await app.quit();
        const again = await ready(t, { cols: 150, rows: 44 });
        await pluginsTab(again, 150);
        await scrollTo(again, heading);
        await scrollTo(again, fieldRow(typed));
      });
    },
  });
}

/** Plugin, slash command, the address its Connect button must open the "Connect an HTTP API" sheet with. */
const CONNECTS = [
  ["slack", "slack", "https://slack.com/api"],
  ["jira", "jira", "https://your-site.atlassian.net"],
  ["notion", "notion", "https://api.notion.com"],
  ["discord", "discord", "https://discord.com/api/v10"],
];

const connects = CONNECTS.map(([id, name, address]) => ({
  id: `plugin-walk.connect-${id}`,
  area: "plugin-walk",
  title: `${id}'s Connect button opens the HTTP API sheet with ${address}, at 150x44 and 45x60`,
  timeoutMs: 120000,
  fixture: { plugins: [id], calm: true },
  async run(t) {
    const app = await ready(t, { cols: 150, rows: 44 });
    for (const [cols, rows] of SIZES) {
      await t.step(`${String(cols)}x${String(rows)}`, async () => {
        await app.resize(cols, rows);
        await app.expectStable(undefined, { ms: 400 });
        await command(app, `/${name}`);
        await app.waitFor(new RegExp(`Connect ${id}`, "iu"), { timeoutMs: 20000 });
        await app.tap("⌁ Connect");
        await app.waitFor("Connect an HTTP API", { timeoutMs: 20000 });
        await app.expectStable(undefined, { ms: 800 });
        const text = (await app.screen()).text.join("\n");
        expect(text.includes(address), `${id} at ${String(cols)}: address not prefilled\n${text}`);
        await app.press("Esc");
        await app.expectStable(undefined, { ms: 400 });
      });
    }
  },
}));

export default [...WALK_PANELS, ...WALK_FORMS, ...connects];
