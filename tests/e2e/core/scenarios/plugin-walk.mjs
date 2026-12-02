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

/** Plugin, slash command, words its panel shows, words it must not. */
/** @type {[string, string, RegExp[], RegExp[]][]} */
const WALKS = [
  ["jira", "jira", [/Connect Jira/u, /Connect/u], []],
  ["otel", "otel", [/not connected/u, /Connect/u], []],
  ["linear", "linear", [/Connect Linear/u], []],
  ["github", "pr", [/GitHub is not connected/u, /Connect/u], [/`/u]],
  ["notifications", "notifications", [/Preferences \(JSON\)/u], [/profileId/u]],
  ["shell-hooks", "hooks", [/No hooks yet/u, /Package settings/u], []],
  ["debugger", "debug", [/Nothing is being debugged/u], [/debug\.breakpoints/u]],
];

export default WALKS.map(([id, name, shows, hides]) => ({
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
        await app.press("Esc");
        await app.expectStable(undefined, { ms: 400 });
      });
    }
  },
}));
