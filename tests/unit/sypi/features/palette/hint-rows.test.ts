import { expect, it } from "vitest";
import { hintRows } from "../../../../../apps/sypi/src/features/palette/hints.tsx";

it("counts wide hint words in cells, not characters", () => {
  // Two four-character words of eight cells each need two rows in ten cells.
  expect(hintRows("{scopes}", ["ああああ", "いいいい"], 10)).toBe(2);
});
