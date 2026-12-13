// WALKTHROUGH 25-27 steps the other walk files leave out: connecting an HTTP API from the palette and using it,
// and changing each Package-settings field a step names (the other form walks change one field per package).
import { createServer } from "node:http";
import { expect } from "../lib/expect.mjs";
import { seedPluginWorkspace } from "../lib/plugin-workspace.mjs";
import { ready, send } from "./kit.js";
import { pluginsTab, scrollTo } from "./plugin-walk.mjs";

const SIZES = [
  [150, 44],
  [45, 60],
];
const CTRL_K = "\x0b"; // the palette chord

const api = createServer((_, res) => {
  res.setHeader("content-type", "application/json");
  res.end('{"lantern":"bright"}');
}).unref();
await new Promise((done) => api.listen(0, "127.0.0.1", done));
const URL = `http://127.0.0.1:${String(api.address().port)}/`;

/**
 * Asks for a tool call and allows each approval card it raises, in order: the tool call, then (when `network`)
 * the request to the connected address, whose title reads "network.request Permission needed". Returns the screen once the answer arrived.
 */
async function askTool(app, key, done, network = false) {
  await send(app, key);
  await app.waitFor("Allow once", { timeoutMs: 40000 });
  await app.click("Allow once");
  if (network) {
    await app.waitFor(/network\.request Permission needed/u, { timeoutMs: 40000 });
    await app.click("Allow once");
  }
  await app.waitFor(done, { timeoutMs: 60000 });
  await app.expectStable(undefined, { ms: 600 });
  const folded = await app.find(/▸ .*[✓⚠]/u);
  if (folded.length > 0) await app.click({ pattern: /▸ .*[✓⚠]/u, last: true });
  await app.expectStable(undefined, { ms: 600 });
  return (await app.screen()).text.join("\n");
}

const httpConnect = {
  id: "walk-steps-e.http-connect",
  area: "walk-steps-e",
  title:
    "25.1 http.request is refused until the palette's Connect an HTTP API is done; then http.get answers",
  timeoutMs: 150000,
  fixture: {
    plugins: ["http-client"],
    calm: true,
    scripts: {
      "call[0]": {
        steps: [{ tool: "http.request", args: { method: "GET", url: URL } }],
        final: "Done[0].",
      },
      "call[1]": { steps: [{ tool: "http.get", args: { url: URL } }], final: "Done[1]." },
    },
  },
  async run(t) {
    seedPluginWorkspace(t.fixture.workspace);
    const app = await ready(t, { cols: 150, rows: 44 });
    await t.step("before connecting the card refuses and names the palette action", async () => {
      const text = await askTool(app, "call[0]", "Done[0].");
      expect(/No HTTP API is connected/u.test(text), `no refusal:\n${text}`);
      expect(/Connect an HTTP API/u.test(text), `refusal does not name the action:\n${text}`);
    });
    await t.step("the palette action connects the loopback API at 45x60", async () => {
      await app.resize(45, 60);
      await app.expectStable(undefined, { ms: 400 });
      await app.type(CTRL_K);
      await app.waitFor("Type a command, session or setting");
      await app.type("Connect an HTTP API");
      await app.expectStable(undefined, { ms: 400 });
      await app.press("Enter");
      await app.waitFor("API address", { timeoutMs: 20000 });
      await app.click("API root");
      await app.type(URL);
      await app.tap({ text: "Connect", last: true });
      await app.waitFor(/Connected http/u, { timeoutMs: 30000 });
      await app.expectStable(undefined, { ms: 400 });
      await app.press("Esc");
    });
    await t.step("http.get now shows the response at 150x44", async () => {
      await app.resize(150, 44);
      await app.expectStable(undefined, { ms: 400 });
      const text = await askTool(app, "call[1]", "Done[1].", true);
      expect(/200/u.test(text) && /lantern/u.test(text), `no response on the card:\n${text}`);
    });
  },
};

/**
 * Plugin, form heading, and the fields a step names: a text field (its empty hint, then one value per size) or a
 * choice (its row of options, then one option per size; the first listed is the default).
 */
/** @type {[string, string, { label: string; hint?: string; options?: string[]; values: string[] }[]][]} */
const FORMS = [
  [
    "github",
    "GitHub settings",
    [
      { label: "Sign-in way", options: ["auto", "gh", "token"], values: ["token", "gh"] },
      { label: "Host", hint: "Host", values: ["ghe.example.com", "git.example.org"] },
    ],
  ],
  [
    "jira",
    "Jira settings",
    [
      {
        label: "Site address",
        hint: "Site address",
        values: ["https://jira.example.com", "https://tracker.example.org"],
      },
      {
        label: "Jira edition",
        options: ["auto", "cloud", "datacenter"],
        values: ["datacenter", "cloud"],
      },
    ],
  ],
  [
    "notion",
    "Notion settings",
    [
      {
        label: "API address",
        hint: "default https://api.notion.com",
        values: ["https://gw.example.com", "https://gw2.example.org"],
      },
    ],
  ],
  [
    "slack",
    "Slack settings",
    [
      {
        label: "Slack members who may message the app",
        hint: "Slack members who may message the app",
        values: ["U01ABCDEF", "U02ABCDEF"],
      },
      {
        label: "Slack members who may answer approvals",
        hint: "Slack members who may answer approvals",
        values: ["U01ABCDEF", "U02ABCDEF"],
      },
    ],
  ],
  [
    "discord",
    "Discord settings",
    [
      {
        label: "Discord users who may message the bot",
        hint: "Discord users who may message the bot",
        values: ["123456789", "987654321"],
      },
      {
        label: "Discord users who may answer approvals",
        hint: "Discord users who may answer approvals",
        values: ["123456789", "987654321"],
      },
    ],
  ],
  [
    "otel",
    "OpenTelemetry export settings",
    [{ label: "Export telemetry", options: ["On", "Off"], values: ["Off", "On"] }],
  ],
];

const rx = (text) =>
  new RegExp(text.replaceAll(/[.*+?^${}()|[\]\\]/gu, "\\$&").replaceAll(" ", "\\s+"), "u");
const row = (value) =>
  new RegExp(`❯ ${value.replaceAll(/[.*+?^${}()|[\]\\]/gu, "\\$&")}(?!\\d)`, "u");
const rowOf = (options) => new RegExp(options.join("\\s{2,}"), "u");

/**
 * Style of the option `word` in the options row: the selected one is drawn differently from the others.
 * Row, column and style come from one frame (a separate locate can see a frame the row has since left);
 * undefined while that frame has no options row.
 */
async function optionStyle(app, options, word) {
  const screen = await app.screen({ cells: true });
  const pattern = rowOf(options);
  const at = screen.text.findIndex((line) => pattern.test(line));
  if (at < 0) return undefined;
  const line = screen.text[at];
  const col = line.indexOf(word, line.search(pattern));
  const run = screen.cells[at].find(([x, length]) => col >= x && col < x + length);
  if (run === undefined) return undefined;
  return JSON.stringify({ fg: run[2], bg: run[3], attrs: run[4] });
}

const forms = FORMS.map(([id, heading, fields]) => ({
  id: `walk-steps-e.settings-${id}`,
  area: "walk-steps-e",
  title: `${id}: each Package settings field its step names can be changed, saves, and is still set after a restart, at 150x44 and 45x60`,
  timeoutMs: 170000,
  fixture: { plugins: [id], calm: true },
  async run(t) {
    const app = await ready(t, { cols: 150, rows: 44 });
    const shown = new Map(fields.map((f) => [f.label, f.hint]));
    let defaultLook;
    for (const [pass, [cols, rows]] of SIZES.entries()) {
      await t.step(
        `${String(cols)}x${String(rows)}: change every named field and save`,
        async () => {
          await app.resize(cols, rows);
          await app.expectStable(undefined, { ms: 400 });
          await pluginsTab(app, cols);
          await scrollTo(app, heading);
          let last;
          for (const f of fields) {
            const value = f.values[pass];
            await scrollTo(app, rx(f.label));
            if (f.options) {
              defaultLook ??= await app.waitFor(() => optionStyle(app, f.options, f.options[0]));
              const hit = await app.locate(rowOf(f.options));
              const line = (await app.screen()).text[hit.row];
              await app.click({ col: line.indexOf(value, hit.col), row: hit.row });
              // Wait for the switch itself, not for a quiet screen: on a loaded machine the selection
              // is drawn more than 400 ms after the press shows.
              const looks = new Map();
              const switched = async () => {
                for (const o of f.options) looks.set(o, await optionStyle(app, f.options, o));
                return (
                  looks.get(value) === defaultLook &&
                  f.options.every((o) => o === value || looks.get(o) !== defaultLook)
                );
              };
              await app.waitFor(switched, { timeoutMs: 8000 }).catch((error) => {
                const why = String(error.message).split("\n")[0];
                throw new Error(
                  `${id}: ${f.label} did not switch to ${value} (${why}); default ${defaultLook}; ${JSON.stringify([...looks])}`,
                );
              });
            } else {
              await scrollTo(app, row(shown.get(f.label)));
              await app.click(row(shown.get(f.label)));
              if (pass > 0) for (let i = 0; i < 40; i += 1) await app.press("Backspace");
              await app.type(value);
              await scrollTo(app, row(value));
              shown.set(f.label, value);
              last = f;
            }
          }
          // Enter in a text field saves the whole form, as the Save settings button does.
          if (last !== undefined) {
            await app.click(row(shown.get(last.label)));
            await app.press("Enter");
            await app.waitFor("Settings saved", { timeoutMs: 8000 });
          }
          await app.expectStable(undefined, { ms: 1500 });
          await app.clickId("button-close");
          // Fail here, not after the restart, when the close does not land.
          await app.waitGone("Search settings", { timeoutMs: 8000 });
          await app.waitFor("Message SyPi", { timeoutMs: 8000 });
          await app.expectStable(undefined, { ms: 400 });
        },
      );
    }
    await t.step("after a restart the saved values are still set", async () => {
      await app.quit();
      const again = await ready(t, { cols: 150, rows: 44 });
      await pluginsTab(again, 150);
      await scrollTo(again, heading);
      for (const f of fields) {
        const value = f.values[SIZES.length - 1];
        await scrollTo(again, rx(f.label));
        if (f.options) {
          expect(
            (await optionStyle(again, f.options, value)) === defaultLook,
            `${id}: ${f.label} is not ${value} after a restart`,
          );
        } else await scrollTo(again, row(value));
      }
    });
  },
}));

export default [httpConnect, ...forms];
