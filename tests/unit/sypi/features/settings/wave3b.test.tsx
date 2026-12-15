import { describe, expect, it } from "vitest";
import { SETTINGS } from "../../../../../apps/sypi/src/config/definitions.ts";
import {
  categorizeTabs,
  hitCounts,
  slug,
  tabsOf,
} from "../../../../../apps/sypi/src/features/settings/model.ts";
import { mountSettings } from "./harness.tsx";

describe("Settings Wave 3B — categorized sidebar, toolbar, previews & Esc flow", () => {
  it("renders every tab from tabsOf() in the categorized sidebar with zero orphaned tabs (R3-018)", async () => {
    const allTabs = tabsOf(SETTINGS.definitions);
    const grouped = categorizeTabs(allTabs);
    const groupedTabs = grouped.flatMap((group) => group.tabs);
    expect(groupedTabs).toEqual(allTabs);
    expect(new Set(groupedTabs).size).toBe(allTabs.length);

    // Unrecognized tabs automatically fall into the Behaviour catch-all group.
    const withUnknown = categorizeTabs([...allTabs, "Experimental Future Tab"]);
    const behaviourGroup = withUnknown.find((group) => group.category === "Behaviour");
    expect(behaviourGroup?.tabs).toContain("Experimental Future Tab");
    expect(withUnknown.flatMap((g) => g.tabs)).toContain("Experimental Future Tab");

    // Mount tall enough so every categorized heading and tab row is rendered in the sidebar.
    const m = await mountSettings({}, [], { columns: 120, rows: 45, still: true });
    await m.open();
    const frame = m.frame();
    expect(frame).toContain("Appearance");
    expect(frame).toContain("Behaviour");
    expect(frame).toContain("Text & labels");
    for (const tab of allTabs) {
      expect(m.view.queryByTestId(`settings-tab-${slug(tab)}`)).not.toBeNull();
    }
  });

  it("shows Revert and Save (N) in the top toolbar when dirty and commits on Save click", async () => {
    const m = await mountSettings({}, [], { columns: 120, rows: 40, still: true });
    await m.open("palette.sessions");
    expect(m.view.queryByRole("button", { name: /^Save/u })).toBeNull();
    expect(m.view.queryByRole("button", { name: "Revert" })).toBeNull();

    // Stage 1 change -> Save (1) + Revert appear in top bar.
    await m.keys("{Enter}");
    expect(m.view.queryByRole("button", { name: "Save (1)" })).not.toBeNull();
    expect(m.view.queryByRole("button", { name: "Revert" })).not.toBeNull();
    expect(m.read("global")).toBe("");

    // Stage 2nd change -> Save (2) appears.
    await m.keys("{ArrowUp}{ArrowRight}");
    const saveBtn = m.view.getByRole("button", { name: "Save (2)" });
    await m.view.user.press(saveBtn);
    await m.settle();

    expect(m.view.queryByRole("button", { name: /^Save/u })).toBeNull();
    expect(m.read("global")).toContain("sessions = false");
    expect(m.read("global")).toContain("maxResults = 51");
  });

  it("displays per-tab search hit counts in the sidebar and unified EmptyState on zero matches", async () => {
    const m = await mountSettings({}, [], { columns: 120, rows: 45, still: true });
    await m.open();
    await m.keys("heartbeat");
    const expected = hitCounts(SETTINGS.definitions, "heartbeat");
    const matchingTabs = Object.entries(expected).filter(([, count]) => count > 0);
    expect(matchingTabs.length).toBeGreaterThan(0);
    for (const [tab, count] of matchingTabs) {
      const badge = m.view.getByTestId(`settings-tab-count-${slug(tab)}`);
      expect(badge).not.toBeNull();
      expect(m.frame()).toContain(String(count));
    }

    // Zero matches -> unified EmptyState with Clear search action.
    await m.keys("{Backspace}".repeat(9));
    await m.keys("zzznomatch999");
    expect(m.view.queryByTestId("settings-empty")).not.toBeNull();
    expect(m.frame()).toContain("No setting matches");
    await m.view.user.press(m.view.getByRole("button", { name: "Clear search" }));
    await m.settle();
    expect(m.view.queryByTestId("settings-empty")).toBeNull();
  });

  it("renders inline live visual previews on Appearance/Theme and collapses them behind Disclosure on narrow viewports", async () => {
    const m = await mountSettings({}, [], { columns: 120, rows: 44, still: true });
    await m.open("layout.density");
    expect(m.view.queryByTestId("settings-preview-appearance")).not.toBeNull();
    expect(m.frame()).toContain("Synthryn Dark");
    expect(m.frame()).toContain("Comfortable");
    // Staging compact density updates the inline preview live before Save.
    await m.keys("{ArrowRight}");
    expect(m.frame()).toContain("Compact");
    expect(m.read("global")).toBe("");

    // On a phone viewport (< 64 cols), the preview collapses behind a Disclosure so rows stay reachable.
    const narrow = await mountSettings({}, [], { columns: 50, rows: 35, still: true });
    await narrow.open("theme.id");
    expect(narrow.view.queryByTestId("settings-preview-appearance")).not.toBeNull();
    // Collapsed by default: the theme preview body is hidden until toggled open.
    expect(narrow.view.queryByTestId("settings-theme-preview")).toBeNull();
    // Browse sections drill-down on narrow viewport (< 64 cols) with Back button.
    await narrow.view.user.press(narrow.view.getByTestId("settings-tab-browse"));
    await narrow.settle();
    expect(narrow.view.queryByTestId("settings-sidebar")).not.toBeNull();
    expect(narrow.view.queryByTestId("settings-back")).not.toBeNull();
    await narrow.view.user.press(narrow.view.getByTestId("settings-back"));
    await narrow.settle();
    expect(narrow.view.queryByTestId("settings-sidebar")).toBeNull();
  });

  it.each(["full", "minimal"] as const)(
    "handles Esc discard flow cleanly in %s mode without trapping focus in search (R3-027)",
    async (mode) => {
      const m = await mountSettings({ global: `[ui]\nmode = "${mode}"\n` }, [], {
        columns: 110,
        rows: 36,
        still: true,
      });

      // 1. Clean state (dirtyCount === 0): Esc inside search input immediately closes Settings.
      await m.open();
      await m.keys("heartbeat");
      expect(m.frame()).toContain("Tool heartbeat");
      await m.keys("{Escape}");
      expect(m.frame()).toContain("TRANSCRIPT");

      // 2. Dirty state (dirtyCount > 0): Esc shows discard confirmation; Keep editing preserves edits;
      //    second Esc cleanly discards and closes Settings.
      await m.open("palette.sessions");
      await m.keys("{Enter}");
      expect(m.view.queryByRole("button", { name: "Save (1)" })).not.toBeNull();
      await m.keys("{Escape}");
      expect(m.view.queryByTestId("settings-discard-notice")).not.toBeNull();
      expect(m.frame()).not.toContain("TRANSCRIPT");

      // Keep editing dismisses warning while keeping the staged change.
      await m.view.user.press(m.view.getByTestId("settings-discard-keep"));
      await m.settle();
      expect(m.view.queryByTestId("settings-discard-notice")).toBeNull();
      expect(m.view.queryByRole("button", { name: "Save (1)" })).not.toBeNull();

      // Esc then second Esc discards and closes Settings cleanly.
      await m.keys("{Escape}");
      expect(m.view.queryByTestId("settings-discard-notice")).not.toBeNull();
      await m.keys("{Escape}");
      expect(m.frame()).toContain("TRANSCRIPT");
      expect(m.config.get().palette.sessions).toBe(true);
    },
  );
});
