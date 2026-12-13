// Settings: every tab opens, search, the editors, persistence across relaunch, narrow and scrolling, key rebinding.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, rowBackground, expectInside } from "../lib/expect.mjs";
import { installed } from "./kit.js";
import { command, ready, textOf } from "./signin.mjs";

/** Sidebar order; a marker that only that tab's body shows. */
export const TABS = [
  ["Appearance", "Theme studio"],
  ["Chat", "Your messages"],
  ["Composer", "Show hint line"],
  ["Header", "Header size"],
  ["Layout", "Left sidebar width"],
  ["Behaviour", "Confirm forgetting"],
  ["Hotkeys", "Next theme"],
  ["Interface", "Find bar"],
  ["Plugins", "Plugin folder path"],
  ["MCP", "MCP servers"],
  ["Skills", "Show path"],
  ["Agents", "Roles"],
  ["Models", "Disabled providers"],
  ["Runtime", "Resume jitter"],
  ["Profiles", "Profile editor"],
  ["Permissions", "Show revoked"],
  ["Destinations", "Network destinations"],
  ["Labels", "Empty transcript"],
];

export async function openSettings(app, marker = "Search settings") {
  await command(app, "/settings");
  await app.waitFor(marker);
  await app.expectStable();
}

/** Opens a tab with the keyboard (Tab = next tab) and lets it settle. */
export async function tabTo(app, name) {
  const at = TABS.findIndex(([tab]) => tab === name);
  for (let i = 0; i < at; i += 1) await app.press("Tab");
  await app.waitFor(TABS[at][1]);
  await app.expectStable();
}

/** Pages a long tab until `text` is on screen: down first (the installed plugins lead the Plugins tab), then back up. */
export async function pageTo(app, text) {
  const re = new RegExp(text);
  for (const key of ["PageDown", "PageUp"])
    for (let i = 0; i < 30; i += 1) {
      const before = await app.text();
      if (re.test(before)) break;
      await app.press(key);
      // A page is drawn some frames after its key, maybe after a quiet spell: wait for this key's page, or a
      // page still to come scrolls the text away once it is found. A screen that stays put is the tab's end.
      const moved = await app
        .waitFor(async () => (await app.text()) !== before, { timeoutMs: 3000 })
        .then(
          () => true,
          () => false,
        );
      await app.expectStable();
      if (!moved) break;
    }
  await app.waitFor(text);
}

/** Presses keys one at a time, letting the screen settle after each (a list moves its selection a beat later). */
async function settled(app, ...keys) {
  for (const key of keys) {
    await app.press(key);
    await app.expectStable(undefined, { ms: 250 });
  }
}

/** A row's "unsaved" marker sits before its value on a wide screen and wraps under it (the value cut with …) on a narrow one. */
const unsaved = (value) => {
  const re = new RegExp(`unsaved\\s+${value}|${value}\\S*…?\\s+unsaved`, "u");
  return (screen) => re.test(screen.text.join("\n"));
};

const tabRows = (name) => `settings-tab-${name.toLowerCase()}`;

/** Opens a tab by name: a click on its sidebar row, or the stepper's arrows where a narrow screen has no sidebar. */
export async function gotoTab(app, name) {
  const shown = (await textOf(app)).match(/‹\s+(\S.*?)\s+\d+\/\d+\s+›/u)?.[1];
  if (shown === undefined) return app.clickId(tabRows(name));
  const delta = TABS.findIndex(([tab]) => tab === name) - TABS.findIndex(([tab]) => tab === shown);
  for (let i = 0; i < Math.abs(delta); i += 1)
    await app.clickId(delta > 0 ? "settings-tab-next" : "settings-tab-prev");
}

/** One scenario's worth of "this tab opens, shows its own body, and the sidebar marks it". */
function tabProblems(screen, name, marker) {
  const problems = [];
  if (screen.text.some((line) => /‹\s+\S.*\d+\/\d+\s+›/u.test(line))) {
    // narrow: a stepper replaces the sidebar, so the tab is marked by the stepper's label
    if (!screen.text.some((line) => new RegExp(`${name}\\s+\\d+/\\d+`, "u").test(line)))
      problems.push(`${name}: the stepper does not name it`);
    if (!screen.text.join("\n").includes(marker)) problems.push(`${name}: body lacks "${marker}"`);
    return problems;
  }
  const body = screen.text.map((line) => line.slice(26)).join("\n");
  if (!body.includes(marker)) problems.push(`${name}: body lacks "${marker}"`);
  const rowOfTab = (tab) => screen.text.findIndex((line) => line.slice(0, 24).trim() === tab);
  const row = rowOfTab(name);
  const other = rowOfTab(TABS[(TABS.findIndex(([tab]) => tab === name) + 2) % TABS.length][0]);
  if (row < 0 || other < 0) problems.push(`${name}: not in the sidebar`);
  else if (rowBackground(screen, row, 0, 24) === rowBackground(screen, other, 0, 24))
    problems.push(`${name}: sidebar row is not highlighted`);
  return problems;
}

const openTab = (name) => ({
  tab: name,
  async run(app, problems) {
    await gotoTab(app, name);
    const [, marker] = TABS.find(([tab]) => tab === name);
    // A tab opens at its top; one with a tall preview or panel shows its rows after a page down.
    let found = false;
    for (let page = 0; page < 4 && !found; page += 1) {
      if (page > 0) await app.press("PageDown");
      try {
        await app.waitFor(marker, { timeoutMs: page === 0 ? 4000 : 1500 });
        found = true;
      } catch {
        // not on screen yet: the next page down may bring it
      }
    }
    if (!found) {
      problems.push(`${name}: never showed "${marker}"`);
      return;
    }
    await app.expectStable();
    problems.push(...tabProblems(await app.screen({ cells: true }), name, marker));
  },
});

/** The range message of Resume jitter; a narrow screen wraps it over lines. */
const refused = (screen) =>
  /whole number from 0 to 600/u.test(screen.text.map((l) => l.trim()).join(" "));

export default [
  {
    id: "settings.tabs-open",
    area: "settings",
    title: "Every Settings tab opens from a click, shows its own body and is marked in the sidebar",
    timeoutMs: 180000,
    async run(t) {
      const app = await ready(t);
      await openSettings(app);
      const problems = [];
      for (const [name] of TABS)
        await t.step(`open ${name}`, () => openTab(name).run(app, problems));
      expect(problems.length === 0, `tabs that failed:\n${problems.join("\n")}`);
    },
  },
  {
    id: "settings.search",
    area: "settings",
    title: "The search field filters settings across tabs, clears back, and Esc leaves it",
    async run(t) {
      const app = await ready(t);
      await openSettings(app);
      await t.step("clicking the field and typing filters", async () => {
        await app.clickId("settings-search");
        await app.type("placeholder");
        await app.waitFor("Placeholder", { timeoutMs: 8000 });
        await app.waitGone("Token overrides", { timeoutMs: 5000 });
      });
      await t.step("an unmatched query says so", async () => {
        await app.type("zzqq");
        await app.waitFor(/No setting/u, { timeoutMs: 5000 });
      });
      await t.step("clearing brings everything back", async () => {
        for (let i = 0; i < 15; i += 1) await app.press("Backspace");
        await app.waitFor("Token overrides", { timeoutMs: 5000 });
      });
      await t.step(
        "Esc leaves the field: the screen closes or the list takes the arrow keys",
        async () => {
          await app.type("x");
          await app.press("Esc");
          await app.expectStable();
          const text = await textOf(app);
          if (text.includes("Search settings") || text.includes("⌕")) {
            await app.press("Down");
            await app.expectStable();
            expect((await app.find("❯")).length === 1, "Esc did not leave the search field");
          }
        },
      );
    },
  },
  {
    id: "settings.editors",
    area: "settings",
    title:
      "Editors: toggle, choice, text, number and list change a value, and bad input is refused with a message",
    async run(t) {
      const app = await ready(t);
      await openSettings(app);
      await t.step("toggle: Enter flips Show hint line and marks it unsaved", async () => {
        await app.press("Tab", "Tab");
        await app.waitFor("Show hint line");
        await app.expectStable();
        await app.press("Enter");
        await app.waitFor(unsaved("false"), { timeoutMs: 5000 });
      });
      await t.step("text: Enter edits Placeholder in place", async () => {
        await settled(app, "Down", "Down", "Enter");
        await app.type("XYZ");
        await app.press("Enter");
        // a narrow screen may wrap the value over lines, so the value and the marker are checked apart
        await app.waitFor(
          (screen) => {
            const text = screen.text.join("\n");
            return /Message\s+SyPiX/u.test(text) && /unsaved/u.test(text);
          },
          { timeoutMs: 5000 },
        );
      });
      await t.step("choice: Right changes Density and marks it unsaved", async () => {
        // Density is the first row of the Layout page, two tabs on from Composer
        for (let i = 0; i < 2; i += 1) await app.press("Tab");
        await app.waitFor(TABS.find(([tab]) => tab === "Layout")[1]);
        await app.expectStable();
        await settled(app, "Right");
        await app.waitFor(unsaved("Compact"), { timeoutMs: 5000 });
      });
      await t.step("number: an out-of-range value is refused with its range", async () => {
        // From Layout to Runtime, counted on the tab list so a merged or added tab keeps the count.
        const steps =
          TABS.findIndex(([tab]) => tab === "Runtime") -
          TABS.findIndex(([tab]) => tab === "Layout");
        for (let i = 0; i < steps; i += 1) await app.press("Tab");
        await app.waitFor("Parallel reads");
        await app.expectStable();
        // Resume jitter sits far down the long Runtime tab: step the selection onto it
        const selected = async () => (await app.find("❯")).map((hit) => hit.row);
        for (let i = 0; i < 200; i += 1) {
          const rows = (await app.screen()).text;
          if ((await selected()).some((row) => rows[row]?.includes("Resume jitter"))) break;
          await settled(app, "Down");
        }
        await app.press("Enter");
        await app.expectStable(); // the editor takes focus a frame after it opens
        await app.type("9999");
        await app.waitFor(refused, { timeoutMs: 5000 });
        await app.press("Enter");
        // the editor stays open on the refused value and keeps showing its range
        await app.expectStable();
        await app.waitFor(refused, { timeoutMs: 5000 });
        // Esc closes the editor: the row is back, still on its default, so nothing was staged
        await app.press("Esc");
        await app.expectStable();
        const screen = (await app.screen()).text;
        const row = (await app.find("Resume jitter"))[0]?.row;
        expect(
          row !== undefined &&
            /\b15\b/u.test(screen[row] ?? "") &&
            !/\b159999\b/u.test(screen.join("\n")),
          "the invalid number was accepted",
        );
      });
      await t.step("list: malformed input is refused with a reason", async () => {
        await settled(app, "Down", "Enter");
        await app.type(",x");
        await app.press("Enter");
        await app.waitFor(/Invalid|must be|expected/iu, { timeoutMs: 5000 });
        await app.press("Esc");
      });
    },
  },
  {
    id: "settings.persist",
    area: "settings",
    title:
      "A changed and saved setting is on disk and shows after a relaunch (composer placeholder)",
    async run(t) {
      const app = await ready(t);
      await openSettings(app);
      await t.step("change Placeholder and Save", async () => {
        await tabTo(app, "Composer");
        await settled(app, "Down", "Down", "Enter");
        for (let i = 0; i < 15; i += 1) await app.press("Backspace");
        await app.type("Say hi to e2e");
        await app.press("Enter");
        await app.waitFor("unsaved");
        await app.clickId("settings-save");
        await app.waitFor("Saved", { timeoutMs: 8000 });
      });
      await t.step("it is written to settings.toml", () => {
        const toml = readFileSync(join(t.fixture.home, "config", "settings.toml"), "utf8");
        expect(
          /composerPlaceholder = ".*Say hi to e2e/u.test(toml),
          `not in settings.toml:\n${toml}`,
        );
      });
      await t.step("quit and relaunch: the composer shows it", async () => {
        // close() ends the client and the runtime: quit() cannot tell a lingering runtime from an orphan
        // because processesOf cuts commands at 160 characters (harness gap, tests/e2e/core/lib/session.mjs).
        await app.close();
        const again = t.launch();
        await again.waitFor("Say hi to e2e", { timeoutMs: 30000 });
      });
    },
  },
  {
    id: "settings.narrow",
    area: "settings",
    title:
      "Settings at 45 columns: a tab stepper replaces the sidebar, stepping changes tab, nothing is clipped",
    async run(t) {
      const app = await ready(t, { cols: 45, rows: 60 });
      await openSettings(app, /Appearance\s+1\/\d+/u);
      await t.step("the stepper shows the tab and its position, inside the screen", async () => {
        const hit = await app.waitFor(/Appearance\s+1\/\d+/u);
        expectInside(hit, { cols: 45, rows: 60 }, "tab stepper");
        const text = await textOf(app);
        expect(
          !/Destinations/u.test(text.split("\n").slice(3, 30).join("\n")),
          "the full sidebar is still listed",
        );
      });
      await t.step("the next arrow moves to the next tab", async () => {
        await app.clickId("settings-tab-next");
        await app.waitFor(/Chat\s+2\/\d+/u);
      });
      await t.step("Tab and the previous arrow work too", async () => {
        await app.press("Tab");
        await app.waitFor(/Composer\s+3\/\d+/u);
        await app.clickId("settings-tab-prev");
        await app.waitFor(/Chat\s+2\/\d+/u);
      });
    },
  },
  {
    id: "settings.plugin-form",
    area: "settings",
    title:
      "A package's settings form (Plugins tab) refuses a bad value, saves a good one and the package uses it at once",
    timeoutMs: 120000,
    async run(t) {
      const app = await ready(t);
      await t.step("install Heartbeat from its folder", async () => {
        await command(app, "/extensions");
        await app.waitId("extensions-path");
        await app.clickId("extensions-path");
        await app.type(fileURLToPath(new URL("../../../../plugins/heartbeat", import.meta.url)));
        await app.press("Enter");
        await app.waitFor("Cancel", { timeoutMs: 20000 });
        await app.clickId("extension-review-confirm");
        await installed(app);
        await app.press("Esc");
        await app.waitFor("Message SyPi");
      });
      await openSettings(app);
      await tabTo(app, "Plugins");
      await pageTo(app, "default 30");
      await t.step("a value out of range is refused with its range", async () => {
        await app.click("default 30");
        await app.type("3");
        await app.press("Enter");
        await app.waitFor(/from 5\s+to 1440/u, { timeoutMs: 5000 });
      });
      await t.step("a valid value saves", async () => {
        await app.press("Backspace");
        await app.type("45");
        await app.press("Enter");
        await app.waitFor("Settings saved", { timeoutMs: 8000 });
      });
      await t.step("the package reads it without a restart", async () => {
        await app.press("Esc");
        await app.press("Esc");
        await app.press("Esc");
        await app.waitFor("Message SyPi");
        await command(app, "/heartbeat");
        await app.waitFor("Every 45 min", { timeoutMs: 15000 });
      });
    },
  },
  {
    id: "settings.scroll",
    area: "settings",
    title:
      "A long tab scrolls: arrow Down keeps the selected row on screen, PgDn and the wheel scroll",
    async run(t) {
      const app = await ready(t, { cols: 150, rows: 30 });
      await openSettings(app);
      await tabTo(app, "Interface");
      const top = async () => (await app.find("Find bar"))[0]?.row;
      await t.step("20 Down presses never lose the selection", async () => {
        for (let i = 0; i < 20; i += 1) {
          await app.press("Down");
          if (i % 5 === 4) {
            await app.expectStable();
            expect(
              (await app.find("❯")).length === 1,
              `no selected row on screen after ${i + 1} Down presses`,
            );
          }
        }
        expect((await top()) === undefined, "the list did not scroll");
      });
      await t.step("PgUp scrolls back to the first row", async () => {
        for (let i = 0; i < 12; i += 1) await settled(app, "PageUp");
        await app.waitFor("Find bar", { timeoutMs: 5000 });
      });
      await t.step("the mouse wheel scrolls the list", async () => {
        await app.scroll("Find bar", "down", 12);
        await app.waitGone("Find bar", { timeoutMs: 5000 });
      });
    },
  },
  {
    id: "settings.key-rebind",
    area: "settings",
    title:
      "Keys tab: Enter on an action captures a new chord and shows it; a Key presets setting is offered",
    async run(t) {
      const app = await ready(t);
      await openSettings(app);
      await tabTo(app, "Hotkeys");
      await t.step("Enter on Next theme starts capturing a chord", async () => {
        await settled(app, "Enter");
      });
      await t.step("the pressed chord replaces the old one and shows as unsaved", async () => {
        await app.press("Alt+g");
        await app.waitFor(
          (screen) =>
            /alt\+g/u.test(
              screen.text[screen.text.findIndex((l) => l.includes("Next theme"))] ?? "",
            ),
          { timeoutMs: 5000 },
        );
        await app.waitFor("unsaved", { timeoutMs: 5000 });
      });
      await t.step("key presets are offered on the same tab", async () => {
        await app.clickId("settings-search");
        await app.type("preset");
        await app.waitFor(/Key presets|Preset/u, { timeoutMs: 5000 });
      });
    },
  },
  {
    id: "settings.plugin-settings",
    area: "settings",
    title:
      "Plugins tab with no plugin installed shows its empty state and the host's plugin-surface settings",
    async run(t) {
      const app = await ready(t);
      await openSettings(app);
      await tabTo(app, "Plugins");
      await t.step("empty state and surfaces", async () => {
        await pageTo(app, "No package asks for a secret");
        await pageTo(app, "Plugin surfaces");
        expect(!/undefined|\[object/u.test(await textOf(app)), "the tab shows placeholder junk");
      });
    },
  },
  {
    id: "settings.home",
    area: "settings",
    title: "Esc leaves Settings after a click inside it, and Alt+H goes home from it",
    async run(t) {
      const app = await ready(t);
      await openSettings(app);
      await t.step("Esc closes Settings even after clicking a setting", async () => {
        await app.clickId("settings-row-theme.id");
        await app.expectStable();
        await app.press("Esc");
        await app.waitFor("Message SyPi", { timeoutMs: 10000 });
      });
      await t.step("Alt+H leaves Settings and shows the home dashboard", async () => {
        await openSettings(app);
        await app.press("Alt+H");
        await app.waitId("home-info", { timeoutMs: 8000 });
        await app.waitGone("Search settings", { timeoutMs: 5000 });
      });
    },
  },
];
