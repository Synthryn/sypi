import { showFocus } from "../../../helpers/sytui-version.ts";
import { describe, expect, it } from "vitest";
import { Button as Pressable } from "@synthryn/sytui";
import { contrast, flatten } from "../../../../apps/sypi/src/theme/color.ts";
import { MINIMUM_LAYER_STEP } from "../../../../apps/sypi/src/theme/derive.ts";
import { buildCatalog } from "../../../../apps/sypi/src/theme/registry.ts";
import { builtinThemes } from "../../../../apps/sypi/src/theme/themes/builtin.ts";
import {
  PRESSED,
  PRESSED_ON_CARD,
  ROW_FOCUS,
  ROW_SURFACE,
} from "../../../../apps/sypi/src/ui/surfaces.tsx";
import { SMALL_CONTROL } from "../../../../apps/sypi/src/ui/control-size.ts";
import { mountKit } from "./testing.tsx";
import { eventually } from "../../../helpers/eventually.ts";

// `active:bg-<role>` names a theme colour; a pressed fill equal to the ground under it shows nothing.
const fillOf = (classes: string, colors: Readonly<Record<string, string>>): string => {
  const role = /active:bg-([a-z-]+)/u.exec(classes)?.[1] ?? "";
  const color = colors[role];
  if (color === undefined) throw new Error(`no colour for ${classes}`);
  return color;
};

describe("the pressed fill of a plain click surface", () => {
  it("stands a layer step off the page and off a raised card, on every theme", () => {
    const themes = buildCatalog(builtinThemes()).themes;
    expect(themes.length).toBeGreaterThan(1);
    for (const theme of themes) {
      const colors = theme.colors as Readonly<Record<string, string>>;
      const { surface = "", raised = "", canvas = "" } = colors;
      const page = flatten(surface, canvas);
      const card = flatten(raised, page);
      const onPage = flatten(fillOf(PRESSED, colors), page);
      const onCard = flatten(fillOf(PRESSED_ON_CARD, colors), card);
      expect(contrast(onPage, page), `${theme.id} on the page`).toBeGreaterThanOrEqual(
        MINIMUM_LAYER_STEP,
      );
      expect(contrast(onCard, card), `${theme.id} on a card`).toBeGreaterThanOrEqual(
        MINIMUM_LAYER_STEP,
      );
    }
  });
});

// By column, since the renamed SyTUI build draws a focus edge in the first cell.
const indented = (frame: string, label: string): boolean =>
  frame.split("\n").some((line) => line.indexOf(label) === 2);

describe("a row that is itself the click surface", () => {
  // The frame shows text, not colour: the tint's states are probed with an indent in its place.
  const probe = ROW_SURFACE.replaceAll("bg-selected", "pl-4");

  it("takes the selection tint while keyboard focus is on it, and only then", async () => {
    const t = await mountKit(
      <div className="flex flex-col">
        <button className={probe} onClick={() => undefined}>
          Alpha
        </button>
        <button className={probe} onClick={() => undefined}>
          Beta
        </button>
      </div>,
      {},
    );
    try {
      // The first button holds focus from the start; Tab moves it, by keyboard, to the second.
      expect(indented(t.view.frame(), "Beta")).toBe(false);
      await showFocus(t.view.user);
      await t.view.user.keyboard("{Tab}");
      await eventually(() => expect(indented(t.view.frame(), "Beta")).toBe(true));
      expect(indented(t.view.frame(), "Alpha")).toBe(false);
    } finally {
      await t.view.unmount();
    }
  });
});

describe("keyboard focus on a row", () => {
  it("shows on a row that is already selected, with a fill that is not the selected one", async () => {
    // The frame shows text, not colour: the focus fill is probed with an indent in its place.
    // The renamed SyTUI build centres a small button in its column; the probe needs it at the left.
    const probe = `self-start ${ROW_FOCUS.replace(/bg-\[[^ ]*/u, "pl-4")}`;
    expect(ROW_FOCUS).not.toContain("bg-selected");
    const t = await mountKit(
      <div className="flex flex-col">
        <Pressable variant="quiet" size={SMALL_CONTROL} className={probe}>
          Alpha
        </Pressable>
        <Pressable variant="quiet" size={SMALL_CONTROL} className={probe}>
          Beta
        </Pressable>
      </div>,
      {},
    );
    try {
      await showFocus(t.view.user);
      await t.view.user.keyboard("{Tab}");
      await eventually(() => expect(indented(t.view.frame(), "Beta")).toBe(true));
    } finally {
      await t.view.unmount();
    }
  });
});
