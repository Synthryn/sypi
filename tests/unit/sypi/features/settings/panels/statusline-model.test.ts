import { describe, expect, it } from "vitest";
import {
  groupOf,
  layoutOf,
  moveGroup,
  reorder,
  reprioritize,
  rowsOf,
  valuesOf,
} from "../../../../../../apps/sypi/src/features/settings/panels/statusline-model.ts";

const base = {
  left: ["a", "b"],
  center: [],
  right: ["c"],
  priority: ["c", "a"],
  unlisted: "right",
  builtin: ["a", "b", "c", "d"],
  contributed: ["plug"],
};

describe("status line layout", () => {
  it("hides a shipped segment no group lists and places a plugin one by `unlisted`", () => {
    const layout = layoutOf(base);
    expect(layout.hidden).toEqual(["d"]);
    expect(layout.right).toEqual(["c", "plug"]);
    expect(layoutOf({ ...base, unlisted: "left" }).left).toEqual(["a", "b", "plug"]);
    const hidden = layoutOf({ ...base, unlisted: "hidden" });
    expect(hidden.hidden).toEqual(["d", "plug"]);
  });

  it("ranks segments the priority setting leaves out last", () => {
    expect(layoutOf(base).rank).toEqual(["c", "a", "b", "plug", "d"]);
  });

  it("moves a segment to the start of the group on its right and the end of the one on its left", () => {
    const layout = layoutOf(base);
    const center = moveGroup(layout, "b", 1);
    expect(center.left).toEqual(["a"]);
    expect(center.center).toEqual(["b"]);
    const right = moveGroup(center, "b", 1);
    expect(right.right).toEqual(["b", "c", "plug"]);
    expect(moveGroup(layout, "c", -1).center).toEqual(["c"]);
    expect(moveGroup(layout, "a", -1)).toBe(layout);
    const gone = moveGroup(layout, "plug", 1);
    expect(groupOf(gone, "plug")).toBe("hidden");
    expect(moveGroup(gone, "plug", 1)).toBe(gone);
  });

  it("reorders within a group and stops at its ends", () => {
    const layout = layoutOf(base);
    expect(reorder(layout, "a", 1).left).toEqual(["b", "a"]);
    expect(reorder(layout, "a", -1)).toEqual(layout);
    expect(rowsOf(reorder(layout, "b", -1))).toEqual(["b", "a", "c", "plug", "d"]);
  });

  it("writes the groups and the priority as the settings read them", () => {
    const next = reprioritize(moveGroup(moveGroup(layoutOf(base), "b", 1), "b", 1), "a", -1);
    expect(valuesOf(next)).toEqual({
      left: "a",
      center: "",
      right: "b,c,plug",
      priority: "a,c,b,plug,d",
    });
  });
});
