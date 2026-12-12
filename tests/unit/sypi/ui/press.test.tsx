import { setTimeout as delay } from "node:timers/promises";
import { describe, expect, it } from "vitest";
import { contrast, flatten } from "../../../../apps/sypi/src/theme/color.ts";
import { MINIMUM_LAYER_STEP } from "../../../../apps/sypi/src/theme/derive.ts";
import { buildCatalog } from "../../../../apps/sypi/src/theme/registry.ts";
import { builtinThemes } from "../../../../apps/sypi/src/theme/themes/builtin.ts";
import { Capped } from "../../../../apps/sypi/src/ui/rounded.tsx";
import { PRESSED, PRESSED_ON_CARD, ROW_SURFACE } from "../../../../apps/sypi/src/ui/surfaces.tsx";
import { mountKit } from "./testing.tsx";

/** The round ends of a filled cell-route row; a quiet row at rest keeps their cells blank. */
const caps = /[\u2590\u258c\ue0b6\ue0b4]/u;

describe("a pressed row", () => {
  it("takes a fill, round ends included, only while it is held, and still runs its click", async () => {
    let clicks = 0;
    const t = await mountKit(
      <div className="flex flex-col">
        <Capped
          fill=""
          radius="rounded-row"
          pad="px-2"
          capPad="px-1"
          onClick={() => {
            clicks += 1;
          }}
        >
          Themes
        </Capped>
      </div>,
      {},
    );
    try {
      const row = (): string =>
        t.view
          .frame()
          .split("\n")
          .find((line) => line.includes("Themes")) ?? "";
      expect(row()).not.toMatch(caps);
      const target = t.view.getByText("Themes");
      await t.view.user.pointer({ target, action: "down" });
      await delay(30);
      expect(row()).toMatch(caps);
      await t.view.user.pointer({ target, action: "up" });
      await delay(30);
      expect(row()).not.toMatch(caps);
      expect(clicks).toBe(1);
    } finally {
      await t.view.unmount();
    }
  });
});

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

const indented = (frame: string, label: string): boolean =>
  frame.split("\n").some((line) => line.startsWith(`  ${label}`));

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
      await delay(30);
      expect(indented(t.view.frame(), "Beta")).toBe(false);
      // The first button holds focus from the start; Tab moves it, by keyboard, to the second.
      await t.view.user.keyboard("{Tab}");
      await delay(30);
      expect(indented(t.view.frame(), "Beta")).toBe(true);
      expect(indented(t.view.frame(), "Alpha")).toBe(false);
    } finally {
      await t.view.unmount();
    }
  });
});
