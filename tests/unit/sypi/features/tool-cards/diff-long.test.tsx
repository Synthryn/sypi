import { afterEach, describe, expect, it } from "vitest";
import { mount, unmountCards } from "./harness.tsx";

afterEach(unmountCards);

const LONG =
  "const veryLongIdentifierName = someFunction(argumentOne, argumentTwo, argumentThree);";
const edit = (path: string) => ({
  id: "c1",
  name: "edit",
  input: JSON.stringify({ path, oldText: LONG, newText: `${LONG}2` }),
  ok: true,
});

describe("long diff lines", () => {
  it.each([40, 60, 100, 150])(
    "end in an ellipsis, never a hard clip, at %i columns",
    async (columns) => {
      for (const path of ["a.txt", "a.ts"]) {
        const m = await mount([edit(path)], {}, false, 24, columns);
        const rows = m.view.frame().split("\n");
        const cut = rows.filter((row) => row.includes("const very"));
        expect(cut.length).toBe(2);
        for (const row of cut) {
          // The card's right edge is a half block; the code ends before it.
          const code = row.replace(/\s*\u258c\s*$/u, "").trimEnd();
          const full = code.endsWith(";") || code.endsWith(";2");
          expect(full || code.endsWith("…")).toBe(true);
        }
        await unmountCards();
      }
    },
  );

  it("wraps instead when diff.longLines is wrap", async () => {
    const m = await mount([edit("a.ts")], { diff: { longLines: "wrap" } }, false, 24, 50);
    expect(m.view.frame()).toContain("argumentThree);2");
    expect(m.view.frame()).not.toContain("…");
  });

  it("ends a split side in an ellipsis too", async () => {
    const m = await mount([edit("a.ts")], { tools: { diffMode: "split" } }, false, 24, 100);
    const row =
      m.view
        .frame()
        .split("\n")
        .find((r) => r.includes("const very")) ?? "";
    expect(row).toContain("…");
  });
});
