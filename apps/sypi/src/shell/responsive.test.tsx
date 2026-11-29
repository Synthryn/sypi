import { afterEach, describe, expect, it } from "vitest";
import { regionsFor } from "./regions.ts";
import { isShort, isSmall, withWindowFit } from "./responsive.ts";
import { sidebarsFeature } from "./sidebars.tsx";
import { mountShell } from "./testing.tsx";
import { testConfig } from "../testing/settings.ts";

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
    expect(withWindowFit(config, 120, 40).density).toBe("comfortable");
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

describe("the header's menu button", () => {
  it("shows on a narrow window and opens nothing wider", async () => {
    const narrow = await mount({ columns: 40, rows: 30 });
    expect(narrow.view.frame()).toContain("Menu");
    await narrow.stop();
    const wide = await mount({ columns: 100, rows: 30 });
    expect(wide.view.frame()).not.toContain("Menu");
  });

  it("follows the setting and its label", async () => {
    const t = await mount({ columns: 100, rows: 30 }, { responsive: { menuButton: "always" } });
    expect(t.view.frame()).toContain("Menu");
    await t.stop();
    const named = await mount(
      { columns: 100, rows: 30 },
      { responsive: { menuButton: "always", menuLabel: "Actions" } },
    );
    expect(named.view.frame()).toContain("Actions");
    await named.stop();
    const never = await mount({ columns: 40, rows: 30 }, { responsive: { menuButton: "never" } });
    expect(never.view.frame()).not.toContain("Menu");
  });

  it("moves with the narrow width setting", async () => {
    const t = await mount({ columns: 80, rows: 30 }, { responsive: { narrowColumns: 90 } });
    expect(t.view.frame()).toContain("Menu");
  });
});

describe("sidebars without room beside the conversation", () => {
  it("offers a panels button that opens the sidebar as a drawer and closes it again", async () => {
    const t = await mount({ columns: 40, rows: 30 });
    expect(t.view.frame()).not.toContain("RIGHTBAR");
    expect(t.view.frame()).toContain("Panels");
    await t.actions.run("sidebar.right.toggle");
    await t.settle();
    expect(t.view.frame()).toContain("RIGHTBAR");
    expect(t.view.frame()).toContain("Close");
    expect(t.view.frame()).not.toContain("TRANSCRIPT");
    await t.actions.run("sidebar.right.toggle");
    await t.settle();
    expect(t.view.frame()).not.toContain("RIGHTBAR");
    expect(t.view.frame()).toContain("TRANSCRIPT");
  });

  it("hides a sidebar that fits when asked, and shows it again", async () => {
    const t = await mount({ columns: 140, rows: 30 });
    await t.settle();
    expect(t.view.frame()).toContain("RIGHTBAR");
    await t.actions.run("sidebar.right.toggle");
    await t.settle();
    expect(t.view.frame()).not.toContain("RIGHTBAR");
    await t.actions.run("sidebar.right.toggle");
    await t.settle();
    expect(t.view.frame()).toContain("RIGHTBAR");
  });

  it("follows the button and label settings", async () => {
    const off = await mount({ columns: 40, rows: 30 }, { responsive: { panelsButton: false } });
    expect(off.view.frame()).not.toContain("Panels");
    await off.stop();
    const named = await mount(
      { columns: 40, rows: 30 },
      { responsive: { panelsLabel: "Side", closeLabel: "Done" } },
    );
    expect(named.view.frame()).toContain("Side");
    await named.actions.run("sidebar.right.toggle");
    await named.settle();
    expect(named.view.frame()).toContain("Done");
  });

  it("decides the regions from the width and what was asked", () => {
    const { layout } = testConfig();
    expect(regionsFor(layout, 40, 30).drawer).toBeUndefined();
    expect(regionsFor(layout, 40, 30, false, { right: true }).drawer).toBe("right");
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
