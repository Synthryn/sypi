import { describe, expect, it } from "vitest";
import { markedRun, unmarked } from "./marked-run.tsx";

const btn = (nodeId: string, label: string) => ({ kind: "button" as const, nodeId, label });

describe("marked button runs", () => {
  it("are two or more buttons that all start with a selection mark", () => {
    expect(markedRun([btn("a", "● web"), btn("b", "○ db")])).toBe(true);
    expect(markedRun([btn("a", "● web")])).toBe(false);
    expect(markedRun([btn("a", "● web"), btn("b", "Refresh")])).toBe(false);
  });

  it("split a label into its words and whether it is selected", () => {
    expect(unmarked("● web")).toEqual({ text: "web", on: true });
    expect(unmarked("○ db")).toEqual({ text: "db", on: false });
  });
});
