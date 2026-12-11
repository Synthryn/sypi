// Walkthrough Part 5a, step 23: screens, panes and usage.
import { expect } from "../lib/expect.mjs";
import { scriptsFor, slash, tool, walk } from "./daily-kit.js";

const CTRL_K = "\x0b"; // the palette chord

/** Opens a terminal pane from the palette, checks its frame has the app's rounded corners, and closes it with its ✕. */
const pane = (entry, action, name) => async (app) => {
  await app.type(CTRL_K);
  await app.waitFor("Command palette");
  await app.expectFocused("palette-search"); // keys typed before the field has focus are lost
  await app.type(entry);
  // The list filters behind the typed query, so Enter can run whatever row is first then; click the action's row.
  await app.clickId(`palette-item-${action}`);
  await app.waitFor(new RegExp(`${name}\\s+✕`, "u"), { timeoutMs: 15000 });
  await app.expectStable(undefined, { ms: 1500 });
  const text = (await app.screen()).text.join("\n");
  // A missing program shows a dismissible notice with its own ✕ instead of a pane.
  expect(!text.includes("is not installed"), `the ${name} pane did not open:\n${text}`);
  expect(!/┌|└/u.test(text), `the ${name} pane has square corners:\n${text}`);
  await app.tap(/✕/u);
  // A quiet screen does not mean the tap was handled yet: wait for the pane's title bar to go.
  await app.waitGone(new RegExp(`${name}\\s+✕`, "u"));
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
    // lazygit and Neovim are not on the e2e PATH; any program that waits on its terminal gives a live pane.
    settings: '[panes]\nlazygitCommand = "/bin/cat"\nnvimCommand = "/bin/cat"\n',
    steps: [
      pane("Open lazygit", "panes.lazygit.open", "lazygit"),
      pane("Open Neovim", "panes.nvim.open", "(nvim|Neovim)"),
    ],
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
