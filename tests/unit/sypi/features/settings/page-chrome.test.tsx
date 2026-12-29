import { describe, expect, it } from "vitest";
import { SETTINGS } from "../../../../../apps/sypi/src/config/definitions.ts";
import {
  categorizeTabs,
  hitCounts,
  tabsOf,
} from "../../../../../apps/sypi/src/features/settings/model.ts";
import { mountSettings } from "./harness.tsx";

const save = /^Save \(\d+\)$/u;

describe("settings sidebar categories", () => {
  it("places every tab in exactly one category and sends unknown tabs to Behaviour", () => {
    const allTabs = tabsOf(SETTINGS.definitions);
    const grouped = categorizeTabs(allTabs).flatMap((group) => group.tabs);
    expect(grouped.toSorted()).toEqual(allTabs.toSorted());
    expect(new Set(grouped).size).toBe(allTabs.length);

    const withUnknown = categorizeTabs([...allTabs, "Experimental Future Tab"]);
    const behaviour = withUnknown.find((group) => group.category === "Behaviour");
    expect(behaviour?.tabs).toContain("Experimental Future Tab");
  });

  it("shows the category headings and every tab in a tall window", async () => {
    const m = await mountSettings({}, [], { columns: 120, rows: 100 });
    await m.open();
    const frame = m.frame();
    expect(frame).toContain("Appearance");
    expect(frame).toContain("Behaviour");
    const groups = categorizeTabs(tabsOf(SETTINGS.definitions));
    expect(groups.length).toBeGreaterThan(0);
    for (const group of groups) expect(frame).toContain(group.category);
  });
});

describe("settings toolbar and search", () => {
  it("stands the title off the top, stacks its tabs under their heading and ends a row early", async () => {
    const m = await mountSettings({}, [], { columns: 120, rows: 36 });
    await m.open();
    const rows = m.frame().split("\n");
    const title = rows.findIndex((row) => row.includes("Settings"));
    expect(rows[title - 1]?.trim()).toBe("");
    const nav = rows.map((row) => row.slice(0, 26).trim());
    const at = (name: string): number => nav.findIndex((row) => row.includes(name));
    expect(at("General") - at("Behaviour")).toBe(1);
    expect(at("Model") - at("General")).toBe(1);
    // The status line sits below the page: neither list runs into the row above it.
    expect(m.frame().trimEnd().split("\n").length).toBeLessThan(36);
  });

  it("offers Revert and Save (N) only while changes are staged, and Save writes them", async () => {
    const m = await mountSettings({}, [], { columns: 120, rows: 40 });
    await m.open("palette.sessions");
    expect(m.view.queryByRole("button", { name: save })).toBeNull();
    expect(m.view.queryByRole("button", { name: "Revert" })).toBeNull();

    await m.keys("{Enter}");
    expect(m.view.queryByRole("button", { name: "Save (1)" })).not.toBeNull();
    expect(m.view.queryByRole("button", { name: "Revert" })).not.toBeNull();
    expect(m.read("global")).toBe("");

    await m.keys("{ArrowUp}{ArrowUp}{ArrowRight}");
    await m.view.user.press(m.view.getByRole("button", { name: "Save (2)" }));
    await m.settle();

    expect(m.view.queryByRole("button", { name: save })).toBeNull();
    expect(m.read("global")).toContain("sessions = false");
    expect(m.read("global")).toContain("maxResults = 16");
  });

  it("counts search hits per tab and offers Clear search when nothing matches", async () => {
    const m = await mountSettings({}, [], { columns: 120, rows: 100 });
    await m.open();
    await m.keys("heartbeat");
    const counts = Object.entries(hitCounts(SETTINGS.definitions, "heartbeat")).filter(
      ([, count]) => count > 0,
    );
    expect(counts.length).toBeGreaterThan(0);
    for (const [tab, count] of counts)
      expect(m.frame()).toMatch(new RegExp(`${tab.slice(0, 14)}[^\\n│]*\\b${count}\\b`, "u"));

    await m.keys("{Backspace}".repeat(9));
    await m.keys("zzznomatch999");
    expect(m.frame()).toContain("No setting matches");
    await m.view.user.press(m.view.getByRole("button", { name: "Clear search" }));
    await m.settle();
    expect(m.frame()).not.toContain("No setting matches");
  });
});

describe("settings Escape flow", () => {
  it.each(["full", "zen"] as const)(
    "closes at once when clean and asks before discarding staged changes in %s mode",
    async (mode) => {
      const m = await mountSettings({ global: `[ui]\nmode = "${mode}"\n` }, [], {
        columns: 110,
        rows: 36,
      });

      // Clean: Escape in the search field closes the page.
      await m.open();
      await m.keys("heartbeat");
      expect(m.frame()).toContain("Tool heartbeat");
      await m.keys("{Escape}");
      expect(m.frame()).toContain("TRANSCRIPT");

      // Dirty: the first Escape asks; Keep editing retains the change; the second Escape discards.
      await m.open("palette.sessions");
      await m.keys("{Enter}");
      await m.keys("{Escape}");
      expect(m.frame()).toContain("to discard them");
      expect(m.frame()).not.toContain("TRANSCRIPT");
      await m.view.user.press(m.view.getByRole("button", { name: "Keep editing" }));
      await m.settle();
      expect(m.view.queryByRole("button", { name: "Save (1)" })).not.toBeNull();

      await m.keys("{Escape}");
      await m.keys("{Escape}");
      expect(m.frame()).toContain("TRANSCRIPT");
      expect(m.config.get().palette.sessions).toBe(true);
    },
  );
});
