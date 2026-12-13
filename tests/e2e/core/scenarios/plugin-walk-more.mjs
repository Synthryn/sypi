// WALKTHROUGH Part 5b/6 steps the other plugin-walk files leave out: the second Package-settings field each
// package names, the Extensions detail view of the plugins whose step names it, Linear's Connect button, and phone width.
import { command, ready } from "./kit.js";
import { expect, expectInside } from "../lib/expect.mjs";
import { pluginsTab, scrollTo } from "./plugin-walk.mjs";

const SIZES = [
  [150, 44],
  [45, 60],
];
const BAD =
  /undefined|NaN|\[object Object\]|TypeError|ENOENT|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}/u;

/** Plugin, form heading, and the two fields its walkthrough step names (a label's last words, so a wrapped label still matches). */
/** @type {[string, string, string[]][]} */
const FIELDS = [
  ["otel", "OpenTelemetry export settings", ["Export telemetry", "Service name"]],
  ["github", "GitHub settings", ["Sign-in way", "Host"]],
  ["jira", "Jira settings", ["Site address", "Jira edition"]],
  ["notion", "Notion settings", ["API address", "Search rows"]],
  ["slack", "Slack settings", ["message the app", "answer approvals"]],
  ["discord", "Discord settings", ["message the bot", "answer approvals"]],
  ["heartbeat", "Heartbeat settings", ["Minutes between check-ins", "Active hours"]],
];

const fields = FIELDS.map(([id, heading, labels]) => ({
  id: `plugin-walk.fields-${id}`,
  area: "plugin-walk",
  title: `${id}: Package settings shows the two fields its walkthrough step names, at 150x44 and 45x60`,
  timeoutMs: 100000,
  fixture: { plugins: [id], calm: true },
  async run(t) {
    const app = await ready(t, { cols: 150, rows: 44 });
    for (const [cols, rows] of SIZES) {
      await t.step(`${String(cols)}x${String(rows)}`, async () => {
        await app.resize(cols, rows);
        await app.expectStable(undefined, { ms: 400 });
        await pluginsTab(app, cols);
        await scrollTo(app, heading);
        for (const label of labels) {
          await scrollTo(app, new RegExp(label.replaceAll(" ", "\\s+"), "u"));
          const text = (await app.screen()).text.join("\n");
          expect(!BAD.test(text), `${id} at ${String(cols)}: ${label}\n${text}`);
        }
        await app.clickId("button-close");
        await app.expectStable(undefined, { ms: 400 });
      });
    }
  },
}));

/** Plugins whose walkthrough step asks to open the Extensions detail view: permissions and trust text. */
const details = [
  "init",
  "scheduler",
  "review",
  "reducer",
  "stream-rules",
  "shell-hooks",
  "export",
  "stats",
  "notifications",
  "usage-insights",
  "cost-guard",
].map((id) => ({
  id: `plugin-walk.detail-${id}`,
  area: "plugin-walk",
  title: `${id}: the Extensions detail view shows Trust and Permissions in plain words, at 150x44 and 45x60`,
  timeoutMs: 100000,
  fixture: { plugins: [id], calm: true },
  async run(t) {
    const app = await ready(t, { cols: 150, rows: 44 });
    for (const [cols, rows] of SIZES) {
      await t.step(`${String(cols)}x${String(rows)}`, async () => {
        await app.resize(cols, rows);
        await app.expectStable(undefined, { ms: 400 });
        await command(app, "/extensions");
        await app.waitFor("Show details", { timeoutMs: 20000 });
        // the card's reading (memory and CPU, or "not running" for a package with no program) moves the buttons when it arrives
        await app.waitFor(/Memory \(JS\) \d|not running/u, { timeoutMs: 30000 });
        await app.expectStable(undefined, { ms: 1500 });
        await app.clickId(await app.waitIdPrefix("extension-info-"));
        await app.waitFor("Trust");
        await app.waitFor("Permissions");
        const text = (await app.screen()).text.join("\n");
        expect(!BAD.test(text), `${id} details at ${String(cols)}:\n${text}`);
        await app.press("Esc");
        await app.press("Esc");
        await app.expectStable(undefined, { ms: 400 });
      });
    }
  },
}));

const linear = {
  id: "plugin-walk.connect-linear",
  area: "plugin-walk",
  title: "linear's panel shows a Connect button that opens setup, at 150x44 and 45x60",
  timeoutMs: 100000,
  fixture: { plugins: ["linear"], calm: true },
  async run(t) {
    const app = await ready(t, { cols: 150, rows: 44 });
    for (const [cols, rows] of SIZES) {
      await t.step(`${String(cols)}x${String(rows)}`, async () => {
        await app.resize(cols, rows);
        await app.expectStable(undefined, { ms: 400 });
        await command(app, "/linear");
        await app.waitFor(/Connect Linear/iu, { timeoutMs: 20000 });
        await app.tap("⌁ Connect");
        await app.waitFor("Connect an HTTP API", { timeoutMs: 20000 });
        await app.expectStable(undefined, { ms: 800 });
        await app.waitFor("API address");
        await app.press("Esc");
        await app.expectStable(undefined, { ms: 400 });
      });
    }
  },
};

/** 30.1-30.4: at about 45x60 the home, composer, slash menu, a modal, Settings, Extensions and one plugin panel fit. */
const phone = {
  id: "plugin-walk.phone-width",
  area: "plugin-walk",
  title:
    "30. At 45x60: home, slash menu, a fullscreen modal with its ×, Settings, Extensions and a plugin panel all fit",
  timeoutMs: 100000,
  fixture: { plugins: ["heartbeat"], calm: true },
  async run(t) {
    const size = { cols: 45, rows: 60 };
    const app = await ready(t, size);
    const fits = async (what, ...targets) => {
      for (const target of targets) expectInside(await app.locate(target), size, what);
      const text = (await app.screen()).text.join("\n");
      expect(!BAD.test(text), `${what}:\n${text}`);
    };
    await t.step("30.1 home and composer: the composer, Send and the status line fit", async () => {
      await fits("home", "Message SyPi", { text: "Send", last: true }, /runtime/u);
    });
    await t.step("30.1 slash menu: typing / lists commands inside the screen", async () => {
      await app.type("/");
      await app.waitFor("/theme", { timeoutMs: 10000 });
      await app.expectStable(undefined, { ms: 400 });
      await fits("slash menu", "/theme", "/new");
      await app.press("Esc");
      await app.press("Backspace");
    });
    await t.step("30.2 a modal goes fullscreen with a title bar and ×", async () => {
      await command(app, "/settings");
      await app.waitFor("Search settings", { timeoutMs: 20000 });
      await app.expectStable(undefined, { ms: 600 });
      const [close] = await app.find("✕");
      expect(
        close !== undefined && close.row <= 6,
        `the × is not in a title bar at the top: ${JSON.stringify(close)}`,
      );
      await fits("Settings", "Search settings", "✕");
      await app.press("Esc");
      await app.expectStable(undefined, { ms: 400 });
    });
    await t.step("30.3 Extensions fits", async () => {
      await command(app, "/extensions");
      await app.waitFor("Show details", { timeoutMs: 20000 });
      await app.expectStable(undefined, { ms: 1500 });
      await fits("Extensions", "Show details", "✕");
      await app.press("Esc");
      await app.expectStable(undefined, { ms: 400 });
    });
    await t.step("30.3 a plugin panel fits", async () => {
      await command(app, "/heartbeat");
      await app.waitFor(/Every 30 min/u, { timeoutMs: 20000 });
      await app.expectStable(undefined, { ms: 1200 });
      await fits("heartbeat panel", /Every 30 min/u, "Run now", "✕");
      await app.press("Esc");
      await app.expectStable(undefined, { ms: 400 });
    });
  },
};

export default [...fields, ...details, linear, phone];
