import { describe, expect, it } from "vitest";
import { SETTINGS } from "../../../../../apps/sypi/src/config/definitions.ts";
import { inMemoryDestinations } from "../../../../../apps/sypi/src/runtime/destinations.ts";
import { destinationsFeature } from "../../../../../apps/sypi/src/features/destinations/index.tsx";
import { mountSettings } from "./harness.tsx";

const firstTab = SETTINGS.definitions.filter((d) => d.ui.tab === SETTINGS.definitions[0]?.ui.tab);
const last = firstTab.at(-1);
// A label, not the description: a long description wraps across rows and never matches as one line.
const lastText = last?.ui.label ?? "";

describe("settings page scrolling", () => {
  it("scrolls every tab with PageDown and PageUp", async () => {
    // A tall window: a page is its height, so the first tab takes a third of the presses.
    const m = await mountSettings({}, [], { rows: 60 });
    await m.open();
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
    await m.open();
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
