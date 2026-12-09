import { describe, expect, it } from "vitest";
import {
  limitRows,
  listRows,
  moved,
  stepped,
  toggled,
} from "../../../../../../apps/sypi/src/features/settings/panels/list-model.ts";

const options = ["a", "b", "c", "d"];

describe("ordered list editor", () => {
  it("lists the chosen ids in order, drops unknown ones and shows the rest off", () => {
    expect(listRows("c, a, zzz", options)).toEqual([
      { id: "c", on: true },
      { id: "a", on: true },
      { id: "b", on: false },
      { id: "d", on: false },
    ]);
  });

  it("turns an id on at the end and off in place", () => {
    expect(toggled("c,a", options, "d")).toBe("c,a,d");
    expect(toggled("c,a,d", options, "a")).toBe("c,d");
  });

  it("moves an on id one place and stops at the ends or for an off id", () => {
    expect(moved("a,b,c", options, "b", -1)).toBe("b,a,c");
    expect(moved("a,b,c", options, "b", 1)).toBe("a,c,b");
    expect(moved("a,b,c", options, "a", -1)).toBe("a,b,c");
    expect(moved("a,b,c", options, "c", 1)).toBe("a,b,c");
    expect(moved("a,b", options, "d", -1)).toBe("a,b");
  });
});

describe("limits editor", () => {
  it("lists capped providers first, then the others, including a cap for an unknown provider", () => {
    expect(limitRows({ y: 2, gone: 1 }, ["x", "y", "z"])).toEqual([
      { id: "y", cap: 2 },
      { id: "gone", cap: 1 },
      { id: "x", cap: undefined },
      { id: "z", cap: undefined },
    ]);
  });

  it("starts a cap at the minimum, steps it within the bounds and removes it below the minimum", () => {
    expect(stepped({}, "x", 1, 1, 4)).toEqual({ x: 1 });
    expect(stepped({}, "x", -1, 1, 4)).toEqual({});
    expect(stepped({ x: 3 }, "x", 1, 1, 4)).toEqual({ x: 4 });
    expect(stepped({ x: 4 }, "x", 1, 1, 4)).toEqual({ x: 4 });
    expect(stepped({ x: 1, y: 2 }, "x", -1, 1, 4)).toEqual({ y: 2 });
  });
});
