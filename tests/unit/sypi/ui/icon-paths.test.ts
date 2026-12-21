import { describe, expect, it } from "vitest";
import { iconCommands, toCanvasCommands } from "../../../../apps/sypi/src/ui/icon-paths.ts";

describe("toCanvasCommands", () => {
  it("makes relative lines, h and v absolute", () => {
    expect(toCanvasCommands("M1 2l3 4h2v-1m1 1 2 2z")).toEqual([
      ["M", 1, 2],
      ["L", 4, 6],
      ["L", 6, 6],
      ["L", 6, 5],
      ["M", 7, 6],
      ["L", 9, 8],
      ["Z"],
    ]);
  });

  it("turns a half-circle arc into cubics that end at the target and stay on the circle", () => {
    const commands = toCanvasCommands("M15 12a3 3 0 1 0-6 0");
    expect(commands.length).toBe(3);
    const last = commands[2] as readonly number[];
    expect(last.slice(5)).toEqual([9, 12]);
    expect(commands.slice(1)).toHaveLength(2);
    for (const command of commands.slice(1) as readonly (readonly number[])[]) {
      const [x = 0, y = 0] = command.slice(5);
      expect(Math.hypot(x - 12, y - 12)).toBeCloseTo(3, 5);
    }
  });

  it("has a drawing for the chrome icons and none for an unknown one", () => {
    expect(iconCommands("settings")?.length).toBeGreaterThan(10);
    expect(iconCommands("gem")).toBeUndefined();
  });
});
