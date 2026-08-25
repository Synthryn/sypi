import { describe, expect, it } from "vitest";
import type { ExtensionContext } from "@synthryn/sypi-coding-agent";
import type { Component, SelectListTheme } from "@synthryn/sypi-tui";
import { pickValue } from "../src/core/tui/selection.ts";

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

const MANY_ITEMS = Array.from({ length: 20 }, (_, index) => ({
  value: `v${index}`,
  label: `label ${index}`,
}));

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
  it("resolves the hovered item's value on enter", async () => {
    const ctx = pickerCtx((component) => component.handleInput?.("\r"));
    await expect(pickValue(ctx, ITEMS, FAKE_LIST_THEME)).resolves.toBe("high");
  });

  it("resolves undefined on esc", async () => {
    const ctx = pickerCtx((component) => component.handleInput?.("\x1b"));
    await expect(pickValue(ctx, ITEMS, FAKE_LIST_THEME)).resolves.toBeUndefined();
  });

  it("mounts through mountBoard's anchored layout with no overlay", async () => {
    const ctx = pickerCtx((component) => {
      expect(component.render(80)).toHaveLength(2); // two items, no extra chrome
      component.handleInput?.("\r");
    });
    await pickValue(ctx, ITEMS, FAKE_LIST_THEME);
  });

  it("caps the anchored list at twelve visible rows", async () => {
    const ctx = pickerCtx((component) => {
      // 12 visible rows plus the scroll indicator — the standard picker geometry.
      expect(component.render(80)).toHaveLength(13);
      expect(component.render(80)[0]).toContain("label 0");
      component.handleInput?.("\r");
    });
    await expect(pickValue(ctx, MANY_ITEMS, FAKE_LIST_THEME)).resolves.toBe("v0");
  });
});
