import { describe, expect, it } from "vitest";
import { fitHints, hintRows } from "../../../../apps/sypi/src/features/key-hints.tsx";

const HINTS = "Up/Down move  Tab next  Enter open  n new  Esc close";

describe("key hints", () => {
  it("keeps every hint when the row is wide enough", () => {
    expect(fitHints(HINTS, 200).map(([key]) => key)).toEqual([
      "Up/Down",
      "Tab",
      "Enter",
      "n",
      "Esc",
    ]);
  });

  it("leaves the least important out of a narrow row, in written order, and keeps Esc and Enter", () => {
    const keys = fitHints(HINTS, 30).map(([key]) => key);
    expect(keys).toEqual(["Enter", "Esc"]);
  });

  it("takes one row when kept to one, however narrow, and wraps otherwise", () => {
    expect(hintRows(HINTS, 20, true)).toBe(1);
    expect(hintRows(HINTS, 20, false)).toBeGreaterThan(1);
  });
});
