import { describe, expect, it } from "vitest";
import { changeLayout } from "../../../../../apps/sypi/src/features/plugin-views/layout.ts";
import {
  parsePreferences,
  selectModules,
  type ModuleDefinition,
  type ModulePreference,
} from "../../../../../apps/sypi/src/features/plugin-views/sidebar.ts";

const runtime: ModuleDefinition = {
  key: "core.runtime-context",
  title: "Runtime context",
  defaultSide: "left",
  defaultPosition: 0,
  defaultExpanded: true,
  available: true,
};
const approvals: ModuleDefinition = {
  key: "core.approvals",
  title: "Approval summary",
  defaultSide: "left",
  defaultPosition: 1,
  defaultExpanded: true,
  available: true,
  follows: "core.runtime-context",
};
const secondary: ModuleDefinition = {
  key: "a.secondary-module",
  title: "Secondary module",
  defaultSide: "right",
  defaultPosition: 1,
  defaultExpanded: false,
  available: false,
};
const choice = (
  key: string,
  side: "left" | "right",
  position: number,
  extra: Partial<ModulePreference> = {},
): ModulePreference => ({ key, visible: true, side, position, expanded: true, ...extra });

const keys = (selected: ReturnType<typeof selectModules>) => selected.map((s) => s.preference.key);

describe("sidebar module selection", () => {
  it("keeps the defaults of a module nobody chose for and applies explicit choices", () => {
    expect(selectModules(undefined, [runtime])).toEqual([
      {
        definition: runtime,
        preference: { key: runtime.key, visible: true, side: "left", position: 0, expanded: true },
        effectiveVisible: true,
      },
    ]);
    const [hidden] = selectModules(
      [choice(runtime.key, "right", 2, { visible: false, expanded: false })],
      [runtime],
    );
    expect(hidden?.preference).toEqual({
      key: runtime.key,
      visible: false,
      side: "right",
      position: 2,
      expanded: false,
    });
    expect(hidden?.effectiveVisible).toBe(false);
  });

  it("orders by side, position and key, and never draws what nothing registers", () => {
    const catalogue = [runtime, secondary];
    const bySide = selectModules(
      [choice(runtime.key, "left", 9), choice(secondary.key, "right", 0)],
      catalogue,
    );
    expect(keys(bySide)).toEqual([runtime.key, secondary.key]);
    expect(bySide.map((s) => s.effectiveVisible)).toEqual([true, false]);
    const byPosition = selectModules(
      [choice(runtime.key, "left", 0), choice(secondary.key, "left", 1)],
      catalogue,
    );
    expect(keys(byPosition)).toEqual([runtime.key, secondary.key]);
    const byKey = selectModules(
      [choice(runtime.key, "left", 0), choice(secondary.key, "left", 0)],
      catalogue,
    );
    expect(keys(byKey)).toEqual([secondary.key, runtime.key]);
  });

  it("shares nothing with its inputs and ignores choices for modules that are not registered", () => {
    const own = choice(runtime.key, "right", 7, { expanded: false });
    const selected = selectModules([own, choice("unregistered.module", "left", 0)], [runtime]);
    expect(selected).toHaveLength(1);
    expect(selected[0]?.preference).toEqual(own);
    expect(selected[0]?.preference).not.toBe(own);
    expect(selected[0]?.definition).not.toBe(runtime);
    const mutable = { ...own };
    const again = selectModules([mutable], [runtime]);
    mutable.visible = false;
    expect(again[0]?.preference.visible).toBe(true);
  });

  it("keeps a module on the rail of the one it follows until the person separates them", () => {
    const both = [runtime, approvals];
    expect(selectModules(undefined, both).map((s) => s.preference.side)).toEqual(["left", "left"]);
    const moved = selectModules([choice(runtime.key, "right", 0)], both);
    expect(moved).toHaveLength(2);
    expect(moved.every((s) => s.preference.side === "right")).toBe(true);
    const split = selectModules(
      [choice(runtime.key, "left", 0), choice(approvals.key, "right", 0)],
      both,
    );
    expect(split.map((s) => s.preference.side)).toEqual(["left", "right"]);
  });

  it("reads the setting and drops what is not a choice", () => {
    expect(parsePreferences("")).toBeUndefined();
    expect(parsePreferences("not json")).toBeUndefined();
    expect(
      parsePreferences(
        '[{"key":"a/b/c","side":"right","position":2,"expanded":false},{"side":"left"},5]',
      ),
    ).toEqual([{ key: "a/b/c", visible: true, side: "right", position: 2, expanded: false }]);
  });
});

describe("layout changes", () => {
  const one = { origin: "o", packageId: "p", contributionId: "one" };
  const two = { ...one, contributionId: "two" };
  const start = [{ slot: "left" as const, contents: [one, two], collapsed: false }];

  it("moves, folds, and re-places a module without touching the others", () => {
    const folded = changeLayout(start, one, "collapse");
    expect(folded[0]?.contents).toEqual([{ ...one, expanded: false }, two]);
    const later = changeLayout(folded, one, "later");
    expect(later[0]?.contents).toEqual([two, { ...one, expanded: false }]);
    const right = changeLayout(later, one, "right");
    expect(right.find((s) => s.slot === "right")?.contents).toEqual([{ ...one, expanded: false }]);
    expect(right.find((s) => s.slot === "left")?.contents).toEqual([two]);
    expect(changeLayout(right, one, "remove").some((s) => s.slot === "right")).toBe(false);
    // The input is not modified.
    expect(start[0]?.contents).toEqual([one, two]);
  });

  it("refuses a layout that would not fit, leaving the caller's draft alone", () => {
    const many = Array.from({ length: 200 }, (_, at) => ({ ...one, contributionId: `m${at}` }));
    expect(() =>
      changeLayout([{ slot: "left", contents: many, collapsed: false }], two, "left"),
    ).toThrow(/capacity/u);
  });
});
