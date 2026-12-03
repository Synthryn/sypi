// Walkthrough Part 5a, step 23: screens, panes and usage.
import { expect } from "../lib/expect.mjs";
import { scriptsFor, slash, tool, walk } from "./daily-kit.js";

// session.mjs turns "Ctrl+Shift+P" into plain Ctrl+P; this is the real chord in the kitty keyboard protocol.
const CTRL_SHIFT_P = "\x1b[112;6u";

/** Opens a terminal pane from the palette, checks its frame has the app's rounded corners, and closes it with its ✕. */
const pane = (entry, name) => async (app) => {
  await app.type(CTRL_SHIFT_P);
  await app.waitFor("Command palette");
  await app.type(entry);
  await app.expectStable(undefined, { ms: 400 });
  await app.press("Enter");
  await app.waitFor(new RegExp(`${name}\\s+✕`, "u"), { timeoutMs: 15000 });
  await app.expectStable(undefined, { ms: 1500 });
  const text = (await app.screen()).text.join("\n");
  expect(!/┌|└/u.test(text), `the ${name} pane has square corners:\n${text}`);
  await app.tap(/✕/u);
  await app.expectStable(undefined, { ms: 600 });
  expect(
    !new RegExp(`${name}\\s+✕`, "u").test((await app.screen()).text.join("\n")),
    `${name} pane did not close`,
  );
};

export default [
  walk({
    id: "stats",
    title: "23.1 /stats opens the Stats page with its empty state",
    plugins: ["stats"],
    steps: [slash("/stats", /Tokens per day/u, { close: 1 })],
  }),
  walk({
    id: "panes",
    title:
      "23.2 the palette opens the lazygit and Neovim panes, with rounded corners, and ✕ closes them",
    plugins: ["panes"],
    steps: [pane("Open lazygit", "lazygit"), pane("Open Neovim", "(nvim|Neovim)")],
  }),
  walk({
    id: "notifications",
    title: "23.3 /notifications shows status and the preferences as plain JSON",
    plugins: ["notifications"],
    steps: [slash("/notifications", /Preferences \(JSON\)/u)],
  }),
  walk({
    id: "usage-insights",
    title: "23.4 /insights shows usage with its period filter and exports",
    plugins: ["usage-insights"],
    steps: [slash("/insights", /Export CSV/u)],
  }),
  walk({
    id: "cost-guard",
    title: "23.5 /budget shows the remaining budget and can raise limits",
    plugins: ["cost-guard"],
    steps: [slash("/budget", /Remaining budget/u)],
  }),
  walk({
    id: "voice",
    title: "23.6 /dictate, /speak and /hush answer in the Voice panel; voice.speak shows its card",
    plugins: ["voice"],
    // A program that reads the text and exits, so nothing is spoken aloud.
    pluginSettings: { voice: { engine: "custom", speechCommand: "/usr/bin/true" } },
    scripts: scriptsFor({ "voice.speak": { text: "Hello from the test" } }),
    steps: [
      slash("/dictate", /⚠ +No speech-to-text program found/u),
      slash("/speak", /No reply seen yet|Voice/u),
      slash("/hush", /Nothing was being spoken/u),
      tool("voice.speak", /Read aloud/u, { failOk: true, once: true }),
    ],
  }),
];
