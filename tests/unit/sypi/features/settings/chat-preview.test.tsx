import { describe, expect, it } from "vitest";
import { mountSettings } from "./harness.tsx";

const rows = (frame: string): string[] => frame.split("\n");
const columnOf = (frame: string, text: string): number =>
  (rows(frame).find((line) => line.includes(text)) ?? "").indexOf(text);

describe("the live preview in Settings", () => {
  it("lists the visual tabs together under Appearance, before the text labels", async () => {
    const m = await mountSettings({}, [], { rows: 120, columns: 120 });
    await m.open("chat.userAlign");
    const tabs = rows(m.frame()).join("\n");
    const order = ["Appearance", "Theme", "Chat  ", "Composer", "Layout", "Text & labels"].map(
      (tab) => tabs.indexOf(tab),
    );
    expect(order).toEqual(order.toSorted((x, y) => x - y));
    expect(order).not.toContain(-1);
  });

  it("draws a staged chat choice before it is saved", async () => {
    const m = await mountSettings({}, [], { rows: 120, columns: 120 });
    await m.open("chat.userAlign");
    expect(m.frame()).toContain("Preview");
    const right = columnOf(m.frame(), "Rename the helper.");
    expect(right).toBeGreaterThan(60);
    await m.keys("{Enter}");
    await m.keys("{Enter}");
    expect(columnOf(m.frame(), "Rename the helper.")).toBeLessThan(right - 30);
    expect(m.read("global")).toBe("");
  });

  it("previews the composer border and the header title as staged", async () => {
    const m = await mountSettings({}, [], { rows: 200, columns: 120 });
    await m.open("header.showTitle");
    const before = m
      .frame()
      .split("\n")
      .filter((line) => line.includes("SyPi")).length;
    await m.keys("{Enter}");
    expect(
      m
        .frame()
        .split("\n")
        .filter((line) => line.includes("SyPi")).length,
    ).toBeGreaterThan(before); // the title is off by default, so staging the toggle adds it
    await m.open("composer.border");
    expect(m.frame()).toContain("Message SyPi");
  });

  it("maps the regions the layout settings give this terminal, staged before they are saved", async () => {
    const m = await mountSettings({}, [], { rows: 60, columns: 120 });
    await m.open("layout.leftSidebarWidth");
    expect(m.frame()).toContain("Your 120×60 terminal");
    expect(m.frame()).toContain("28 columns");
    expect(m.frame()).toContain("32 columns");
    expect(m.frame()).toContain("Approval panel, 6 to 16 rows");
    await m.keys("{ArrowRight}");
    expect(m.frame()).toContain("29 columns");
    expect(m.read("global")).toBe("");
  });

  it("says which region a threshold hides at this size, and the map leaves it out", async () => {
    const m = await mountSettings(
      { global: "[layout]\nleftSidebarMinColumns = 130\ncondenseRows = 80\n" },
      [],
      { rows: 60, columns: 120 },
    );
    await m.open("layout.leftSidebarMinColumns");
    expect(m.frame()).toContain("Left sidebar: hidden below 130 columns.");
    expect(m.frame()).toContain("Todos and intent line: hidden below 80 rows.");
    expect(m.frame()).not.toContain("28 columns");
    expect(m.frame()).toContain("32 columns");
    expect(m.frame()).not.toContain("Right sidebar: hidden");
  });

  it("draws the composer preview with the mounted interface's own composer, following staged settings", async () => {
    const full = await mountSettings({}, [], { rows: 200, columns: 120 });
    await full.open("composer.border");
    expect(full.frame()).toContain("Message SyPi");
    const zen = await mountSettings({ global: '[ui]\nmode = "zen"\n' }, [], {
      rows: 200,
      columns: 120,
    });
    await zen.open("composer.border");
    expect(zen.frame()).toContain("Preview · Zen");
    expect(zen.frame()).not.toContain("Preview · Full");
    expect(full.frame()).toContain("Preview · Full");
    expect(zen.frame()).not.toBe(full.frame());
    // Zen draws no layout map: the panel layout belongs to Full.
    await zen.open("layout.leftSidebarWidth");
    expect(zen.frame()).not.toContain("Your 120×60 terminal");
    expect(zen.frame()).toContain("previewed in Full");
  });

  it("removes the hint line from the zen preview when the staged toggle is turned off", async () => {
    const m = await mountSettings({ global: '[ui]\nmode = "zen"\n' }, [], {
      rows: 200,
      columns: 140,
    });
    await m.open("ui.hints");
    expect(m.frame()).toContain("enter send");
    await m.keys("{Enter}");
    expect(m.frame()).not.toContain("enter send");
    expect(m.read("global")).not.toContain("hints");
  });

  it("names the minimal interface on its own preview", async () => {
    const m = await mountSettings({ global: '[ui]\nmode = "minimal"\n' }, [], {
      rows: 200,
      columns: 120,
    });
    await m.open("composer.border");
    expect(m.frame()).toContain("Preview · Minimal");
  });
});
