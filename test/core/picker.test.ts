import { afterEach, describe, expect, it } from "vitest";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { Component, SelectListTheme } from "@earendil-works/pi-tui";
import { openBoardCount, resetOpenBoards } from "../../core/board.ts";
import { BOARD_LAYOUT, BOARD_MAX_VISIBLE, pickValue } from "../../core/picker.ts";

/** Identity SelectListTheme so the picker builds without an initialized theme. */
const FAKE_LIST_THEME: SelectListTheme = {
  selectedPrefix: (t) => t,
  selectedText: (t) => t,
  description: (t) => t,
  scrollInfo: (t) => t,
  noMatch: (t) => t,
};

const ITEMS = [
  { value: "high", label: "!! high" },
  { value: "low", label: "low" },
];

/**
 * A ctx whose `ui.custom` mounts the factory's component (stub tui/theme/
 * keybindings) and hands it to `drive`, resolving whatever the component's
 * `done` reports — the anchored-mount seam pickValue runs through in the TUI.
 */
function pickerCtx(drive: (component: Component) => void): Pick<ExtensionContext, "ui"> {
  const custom = (
    factory: (
      tui: undefined,
      theme: undefined,
      keybindings: undefined,
      done: (result: string | undefined) => void,
    ) => Component,
    options: { overlay?: boolean },
  ): Promise<string | undefined> =>
    new Promise((resolve) => {
      expect(options).toEqual({ overlay: false });
      const component = factory(undefined, undefined, undefined, resolve);
      drive(component);
    });
  return { ui: { custom } } as unknown as Pick<ExtensionContext, "ui">;
}

describe("core/picker pickValue", () => {
  afterEach(() => {
    resetOpenBoards();
  });

  it("resolves the hovered item's value on enter", async () => {
    const ctx = pickerCtx((component) => component.handleInput?.("\r"));
    await expect(pickValue(ctx, ITEMS, FAKE_LIST_THEME)).resolves.toBe("high");
  });

  it("resolves undefined on esc", async () => {
    const ctx = pickerCtx((component) => component.handleInput?.("\x1b"));
    await expect(pickValue(ctx, ITEMS, FAKE_LIST_THEME)).resolves.toBeUndefined();
  });

  it("mounts through boardWithSeparator: trailing blank row + open-board signal", async () => {
    const ctx = pickerCtx((component) => {
      expect(component.render(80).at(-1)).toBe("");
      expect(openBoardCount()).toBe(1);
      component.handleInput?.("\r");
    });
    await pickValue(ctx, ITEMS, FAKE_LIST_THEME);
  });

  it("exports the standard anchored-list geometry", () => {
    expect(BOARD_MAX_VISIBLE).toBe(12);
    expect(BOARD_LAYOUT).toEqual({ minPrimaryColumnWidth: 12, maxPrimaryColumnWidth: 48 });
  });
});
