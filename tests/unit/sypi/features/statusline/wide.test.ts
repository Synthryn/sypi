import { describe, expect, it } from "vitest";
import { fitSegments } from "../../../../../apps/sypi/src/features/statusline/layout.ts";
import { clip } from "../../../../../apps/sypi/src/features/statusline/view-parts.tsx";
import { cells } from "../../../../../apps/sypi/src/text/graphemes.ts";

describe("status line with wide text", () => {
  it("counts terminal cells, not characters", () => {
    expect(cells(clip("日本語ブランチ修正", 8, "…"))).toBeLessThanOrEqual(8);
    const groups = [[{ id: "model", text: "m" }], [], [{ id: "branch", text: "日本語ブランチ" }]];
    expect(
      fitSegments(groups, [], " · ", 16)
        .flat()
        .map((item) => item.id),
    ).toEqual(["model"]);
  });
});
