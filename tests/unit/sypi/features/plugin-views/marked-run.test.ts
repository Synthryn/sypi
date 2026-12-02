import { describe, expect, it } from "vitest";
import {
  markedRun,
  unmarked,
} from "../../../../../apps/sypi/src/features/plugin-views/marked-run.tsx";

const btn = (nodeId: string, label: string) => ({ kind: "button" as const, nodeId, label });

describe("marked button runs", () => {
  it("are two or more buttons that all start with a selection mark", () => {
    expect(markedRun([btn("a", "● web"), btn("b", "○ db")])).toBe(true);
    expect(markedRun([btn("a", "● web")])).toBe(false);
    expect(markedRun([btn("a", "● web"), btn("b", "Refresh")])).toBe(false);
  });

  it("also are two or more buttons that all say whether they are the picked one", () => {
    const tab = (nodeId: string, selected: boolean) => ({ ...btn(nodeId, nodeId), selected });
    expect(markedRun([tab("a", true), tab("b", false)])).toBe(true);
    expect(markedRun([tab("a", true), btn("b", "Refresh")])).toBe(false);
  });

  it("split a label into its words and whether it is selected", () => {
    expect(unmarked("● web")).toEqual({ text: "web", on: true });
    expect(unmarked("○ db")).toEqual({ text: "db", on: false });
  });
});
