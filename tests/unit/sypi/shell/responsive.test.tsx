import { afterEach, describe, expect, it } from "vitest";
import { regionsFor } from "../../../../apps/sypi/src/shell/regions.ts";
import { isShort, isSmall, withWindowFit } from "../../../../apps/sypi/src/shell/responsive.ts";
import { sidebarsFeature } from "../../../../apps/sypi/src/shell/sidebars.tsx";
import { mountShell } from "./testing.tsx";
import { testConfig } from "../../../../apps/sypi/src/testing/settings.ts";

let mounted: { readonly stop: () => Promise<void> } | undefined;
afterEach(async () => {
  await mounted?.stop();
  mounted = undefined;
});

const mount = async (
  size: { columns: number; rows: number },
  settings: Record<string, Record<string, unknown>> = {},
) => {
  const t = await mountShell([sidebarsFeature], settings, size);
  mounted = t;
  return t;
};

describe("the window density", () => {
  const config = testConfig();
  it("turns compact below the width or the height the settings name, and only then", () => {
    expect(isSmall(config.responsive, 120, 40)).toBe(false);
    expect(isSmall(config.responsive, 40, 40)).toBe(true);
    expect(isSmall(config.responsive, 120, 20)).toBe(true);
    expect(withWindowFit(config, 120, 40).density).toBe("default");
    expect(withWindowFit(config, 40, 40).density).toBe("compact");
  });

  it.each([
    ["autoCompact", { autoCompact: false }, 40, 20, false],
    ["compactBelowColumns", { compactBelowColumns: 30 }, 40, 40, false],
    ["compactBelowRows", { compactBelowRows: 10 }, 120, 20, false],
    ["compactBelowColumns raised", { compactBelowColumns: 130 }, 120, 40, true],
  ] as const)("follows %s", (_name, patch, columns, rows, small) => {
    const changed = testConfig({ responsive: patch });
    expect(isSmall(changed.responsive, columns, rows)).toBe(small);
  });
});

const NARROW_MENU = { responsive: { menuButton: "narrow" } };
const button = (
  t: { view: { queryByRole: (role: "button", options: { name: string }) => unknown } },
  name: string,
) => t.view.queryByRole("button", { name }) !== null;

describe("the header's menu button", () => {
  it("shows on a narrow window and not a wider one when it is set to narrow", async () => {
    const narrow = await mount({ columns: 40, rows: 30 }, NARROW_MENU);
    expect(button(narrow, "Menu")).toBe(true);
    await narrow.stop();
    const wide = await mount({ columns: 100, rows: 30 }, NARROW_MENU);
    expect(button(wide, "Menu")).toBe(false);
  });

  it("shows everywhere by default and follows the setting and its label", async () => {
    const t = await mount({ columns: 100, rows: 30 });
    expect(button(t, "Menu")).toBe(true);
    await t.stop();
    const named = await mount({ columns: 100, rows: 30 }, { responsive: { menuLabel: "Actions" } });
    expect(button(named, "Actions")).toBe(true);
    expect(button(named, "Menu")).toBe(false);
    await named.stop();
    const never = await mount({ columns: 40, rows: 30 }, { responsive: { menuButton: "never" } });
    expect(button(never, "Menu")).toBe(false);
  });

  it("moves with the narrow width setting", async () => {
    const t = await mount(
      { columns: 80, rows: 30 },
      { responsive: { menuButton: "narrow", narrowColumns: 90 } },
    );
    expect(button(t, "Menu")).toBe(true);
  });

  it("is an icon button: the icon and its name, not a word on the screen", async () => {
    const t = await mount({ columns: 100, rows: 30 });
    expect(t.view.frame()).toContain("\u2318");
    expect(t.view.frame()).not.toContain("Menu");
  });
});

describe("sidebars without room beside the conversation", () => {
  it("offers a panels button that opens the sidebar as a drawer and closes it again", async () => {
    const t = await mount({ columns: 40, rows: 30 });
    expect(t.view.frame()).not.toContain("RIGHTBAR");
    expect(button(t, "Panels")).toBe(true);
    await t.actions.run("sidebar.right.toggle");
    await t.settle();
    expect(t.view.frame()).toContain("RIGHTBAR");
    expect(button(t, "Close")).toBe(true);
    expect(t.view.frame()).not.toContain("TRANSCRIPT");
    await t.actions.run("sidebar.right.toggle");
    await t.settle();
    expect(t.view.frame()).not.toContain("RIGHTBAR");
    expect(t.view.frame()).toContain("TRANSCRIPT");
  });

  it("draws the session drawer with one edge, as wide as its setting", async () => {
    const t = await mount({ columns: 60, rows: 16 });
    await t.actions.run("sidebar.left.toggle");
    await t.settle();
    const lines = t.view.frame().split("\n");
    expect(lines[0]).not.toMatch(/^╭/u);
    const row = lines.find((line) => line.includes("Sessions")) ?? "";
    expect(row.split("│")).toHaveLength(2);
  });

  it("opens a right panel that fits only when asked, and closes it again", async () => {
    const t = await mount({ columns: 140, rows: 30 });
    await t.settle();
    expect(t.view.frame()).not.toContain("RIGHTBAR");
    await t.actions.run("sidebar.right.toggle");
    await t.settle();
    expect(t.view.frame()).toContain("RIGHTBAR");
    await t.actions.run("sidebar.right.toggle");
    await t.settle();
    expect(t.view.frame()).not.toContain("RIGHTBAR");
  });

  it("follows the button and label settings", async () => {
    const off = await mount({ columns: 40, rows: 30 }, { responsive: { panelsButton: false } });
    expect(button(off, "Panels")).toBe(false);
    await off.stop();
    const named = await mount(
      { columns: 40, rows: 30 },
      { responsive: { panelsLabel: "Side", closeLabel: "Done" } },
    );
    expect(button(named, "Side")).toBe(true);
    await named.actions.run("sidebar.right.toggle");
    await named.settle();
    expect(button(named, "Done")).toBe(true);
  });

  it("decides the regions from the width and what was asked", () => {
    const { layout } = testConfig();
    expect(regionsFor(layout, 40, 30).drawer).toBeUndefined();
    expect(regionsFor(layout, 40, 30, false, { right: true }).drawer).toBe("right");
    // Docked first, then the window shrank: the panel steps aside instead of covering the chat.
    expect(
      regionsFor(layout, 40, 30, false, { right: true, rightDocked: true }).drawer,
    ).toBeUndefined();
    expect(regionsFor(layout, 40, 30, false, { left: true }).drawer).toBe("left");
    expect(regionsFor(layout, 140, 30, false, { right: true }).drawer).toBeUndefined();
    expect(regionsFor(layout, 140, 30, false, { right: false }).right).toBe(false);
    expect(regionsFor(layout, 40, 30, true, { right: true }).drawer).toBeUndefined();
  });
});

describe("the window fit", () => {
  const config = testConfig();
  it("leaves the composer's own minimum rows while the window is tall", () => {
    expect(withWindowFit(config, 120, 40).composer.minRows).toBe(config.composer.minRows);
  });

  it("keeps one row for an empty composer while the window is short, whatever it is wide", () => {
    expect(withWindowFit(config, 120, 20).composer.minRows).toBe(1);
    expect(withWindowFit(config, 120, 20).density).toBe("compact");
    const off = testConfig({ responsive: { autoCompact: false } });
    expect(withWindowFit(off, 40, 20)).toBe(off);
  });
});

describe("a short window", () => {
  it("is decided by the height alone and follows the settings", () => {
    const config = testConfig();
    expect(isShort(config.responsive, 20)).toBe(true);
    expect(isShort(config.responsive, 40)).toBe(false);
    expect(isShort(testConfig({ responsive: { autoCompact: false } }).responsive, 20)).toBe(false);
    expect(isShort(testConfig({ responsive: { compactBelowRows: 50 } }).responsive, 40)).toBe(true);
  });
});
