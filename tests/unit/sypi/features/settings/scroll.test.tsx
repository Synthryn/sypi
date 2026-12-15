import { describe, expect, it } from "vitest";
import { SETTINGS } from "../../../../../apps/sypi/src/config/definitions.ts";
import { inMemoryDestinations } from "../../../../../apps/sypi/src/runtime/destinations.ts";
import { destinationsFeature } from "../../../../../apps/sypi/src/features/destinations/index.tsx";
import { mountSettings } from "./harness.tsx";

// The Appearance tab: the first registered, and the one whose editors sit above its settings.
const firstTab = SETTINGS.definitions.filter((d) => d.ui.tab === SETTINGS.definitions[0]?.ui.tab);
const last = firstTab.at(-1);
// A label, not the description: a long description wraps across rows and never matches as one line.
const lastText = last?.ui.label ?? "";

/** Wheels the list over a word in its middle row, as the search row and the sidebar do not scroll it. */
const wheel = async (m: Awaited<ReturnType<typeof mountSettings>>, rows: number): Promise<void> => {
  const words = m
    .frame()
    .split("\n")
    .map((line) => /[A-Za-z]{4,}(?: [a-z]{2,})+/u.exec(line.slice(26))?.[0])
    .filter((text) => text !== undefined);
  const frame = m.frame();
  const once = words.filter((text) => frame.indexOf(text) === frame.lastIndexOf(text));
  const middle = once[Math.floor(once.length / 2)];
  if (middle === undefined) throw new Error("nothing to wheel over");
  await m.view.user.scroll(m.view.getByText(new RegExp(middle, "u")), rows);
  await m.settle();
};

describe("settings page scrolling", () => {
  it("scrolls every tab with PageDown and PageUp", async () => {
    // A tall window: a page is its height, so the first tab takes a third of the presses.
    const m = await mountSettings({}, [], { rows: 60 });
    await m.open(firstTab[0]?.id);
    expect(lastText).not.toBe("");
    expect(m.frame()).not.toContain(lastText);
    // A page scroll moves no selection, so one render shows it; the first tab takes a page per window of rows.
    const page = async (key: string): Promise<void> => {
      await m.view.user.keyboard(key);
      await m.settle();
    };
    for (let at = 0; at < 80 && !m.frame().includes(lastText); at += 1) await page("{PageDown}");
    expect(m.frame()).toContain(lastText);
    expect(m.frame()).not.toContain("Theme");
    for (let at = 0; at < 80 && m.frame().includes(lastText); at += 1) await page("{PageUp}");
    expect(m.frame()).not.toContain(lastText);
  });

  it("scrolls with the wheel over the list", async () => {
    const m = await mountSettings({}, [], { still: true });
    await m.open(firstTab[0]?.id);
    const rows = m.view.getByText(/The active theme/u);
    for (let at = 0; at < 60 && !m.frame().includes(lastText); at += 1) {
      await m.view.user.scroll(rows, 50);
      await m.settle();
    }
    expect(m.frame()).toContain(lastText);
  });

  it("scrolls the selected setting into view when it is far down, and back when the arrows wrap", async () => {
    const m = await mountSettings();
    const marked = (): string =>
      m
        .frame()
        .split("\n")
        .filter((line) => line.includes("\u276F"))
        .join("");
    await m.open(last?.id);
    expect(marked()).toContain(last?.ui.label ?? "?");
    await m.keys("{ArrowDown}");
    expect(marked()).toContain(firstTab[0]?.ui.label ?? "?");
  });

  it("leaves the list where the user scrolled it when a resize reflows the selected row", async () => {
    const m = await mountSettings({}, [], { columns: 120, rows: 24, still: true });
    // The longest tab, so cards sit below the selected one and the first can scroll out of view.
    const tab = [...new Set(SETTINGS.definitions.map((d) => d.ui.tab))]
      .map((name) => SETTINGS.definitions.filter((d) => d.ui.tab === name))
      .reduce((most, defs) => (defs.length > most.length ? defs : most), firstTab);
    const first = tab[0];
    await m.open(first?.id);
    const label = new RegExp(`\u276F ${first?.ui.label ?? "?"}\\s`, "u");
    expect(m.frame()).toMatch(label);
    // Past the selected row's whole card: on a rewrap the feed puts the first card in view at its top.
    // The card holds the run of the tab's settings in the selected one's group.
    const run = tab.findIndex((d) => d.ui.group !== first?.ui.group);
    const end = tab[run - 1]?.ui.label ?? "?";
    for (let at = 0; at < 40 && m.frame().includes(end); at += 1) await wheel(m, 1);
    // Then its bottom border and the gap below it.
    await wheel(m, 3);
    expect(m.frame()).not.toContain("\u276F");
    // Wider rows, then the narrow layout that drops the sidebar: neither is a request to see the selection.
    for (const columns of [100, 45]) {
      await m.view.user.resize(columns, 24);
      await m.settle();
      await m.settle();
      expect(m.frame()).not.toMatch(label);
    }
  });

  it("leaves the list alone when a narrower width makes the mounted selected row taller", async () => {
    const m = await mountSettings({}, [], { columns: 120, rows: 30, still: true });
    // The last setting of the first card: opened, it shows at the foot of the list, below the tab's panel.
    const run = firstTab.findIndex((d) => d.ui.group !== firstTab[0]?.ui.group);
    const end = firstTab[run - 1]?.ui.label ?? "?";
    await m.open(firstTab[run - 1]?.id);
    const row = (text: string): number =>
      m
        .frame()
        .split("\n")
        .findIndex((line) => line.includes(text));
    const panel = row("Status line");
    expect(panel).toBeGreaterThan(0);
    expect(row(`\u276F ${end}`)).toBeGreaterThan(panel);
    // Narrower rows wrap its description past the list's foot: a reflow of a row on screen, not a move.
    await m.view.user.resize(70, 30);
    await m.settle();
    await m.settle();
    // Still at the tab's top: the panel shows and the grown row sits below the foot, not scrolled to.
    expect(row("Status line")).toBeGreaterThan(0);
    expect(m.frame()).not.toContain("\u276F");
  });

  it("brings the selected row back when the user moves the selection or opens its field", async () => {
    const m = await mountSettings({}, [], { columns: 120, rows: 30, still: true });
    await m.open(firstTab[0]?.id);
    const next = new RegExp(`\u276F ${firstTab[1]?.ui.label ?? "?"}\\s`, "u");
    const away = async (): Promise<void> => {
      for (let at = 0; at < 40 && m.frame().includes("\u276F"); at += 1) {
        await wheel(m, 1);
      }
      expect(m.frame()).not.toContain("\u276F");
    };
    await away();
    await m.keys("{ArrowDown}");
    expect(m.frame()).toMatch(next);
    await away();
    await m.keys("{Enter}");
    expect(m.frame()).toMatch(next);
  });
});

const mount = () =>
  mountSettings({}, [destinationsFeature({ source: inMemoryDestinations() })], { rows: 50 });

describe("a panel on the page's tab", () => {
  it("sits above the settings of its tab, so it is on screen without scrolling", async () => {
    const m = await mount();
    await m.open("destinations.defaultMethod");
    const frame = m.frame();
    expect(frame).toContain("No destinations");
    expect(frame.indexOf("No destinations")).toBeLessThan(frame.indexOf("New destination method"));
  });

  it("takes the keyboard from the first setting and gives it back with Escape", async () => {
    const m = await mount();
    await m.open("destinations.defaultMethod");
    await m.keys("{ArrowUp}");
    await m.keys("{Enter}");
    expect(m.frame()).toContain("Destination URL");
    await m.keys("alerts");
    expect(m.frame()).toContain("alerts");
    await m.keys("{Escape}");
    expect(m.frame()).toContain("Settings");
    await m.keys("{ArrowDown}");
    const marked = m
      .frame()
      .split("\n")
      .filter((line) => line.includes("\u276F"));
    expect(marked.join("")).toContain("Show revision");
  });
});
