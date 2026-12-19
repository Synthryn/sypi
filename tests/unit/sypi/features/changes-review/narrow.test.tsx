import { afterEach, describe, expect, it } from "vitest";
import { TWO_HUNKS, mountReview } from "./harness.tsx";

const EDITS = [
  ["c1", { path: "src/app.ts", diff: TWO_HUNKS }],
  ["c2", { path: "docs/readme.md", oldText: "before text", newText: "after text\nmore" }],
] as const;

let unmount: (() => Promise<void>) | undefined;
afterEach(async () => {
  await unmount?.();
  unmount = undefined;
});

async function lines(columns: number, settings: Record<string, Record<string, unknown>> = {}) {
  const m = await mountReview(EDITS, { settings, columns, rows: 40 });
  unmount = () => m.unmount();
  await m.open();
  return m.view.frame().split("\n");
}

describe("the change review on a phone-width window", () => {
  it("names each action in words on a row under the heading, not by a bare key", async () => {
    const all = await lines(45);
    const heading = all.findIndex((line) => line.includes("Change 1 of 2"));
    // The list of files is above the change, so the change has the whole width.
    expect(all.findIndex((line) => line.includes("docs/readme.md"))).toBeLessThan(heading);
    expect(all[heading]).not.toContain("Revert");
    const words = all.slice(heading + 1, heading + 3).join(" ");
    for (const word of ["Revert", "Copy", "Open"]) expect(words).toContain(word);
  });

  it("keeps the keys beside the heading between phone width and the compact limit", async () => {
    const all = await lines(70);
    const heading = all.find((line) => line.includes("Change 1 of 2"));
    expect(heading?.replaceAll(/[\s▐▌]+/gu, " ")).toContain("y r c o a");
  });

  it("follows the narrow width setting", async () => {
    const all = await lines(70, { responsive: { narrowColumns: 80 } });
    const heading = all.find((line) => line.includes("Change 1 of 2"));
    expect(heading).not.toContain("y r c o a");
  });

  it("follows the stacked file list rows setting", async () => {
    const rows = async (stackedListRows: number) => {
      await unmount?.();
      return (await lines(45, { changesReview: { stackedListRows } })).filter((line) =>
        /app\.ts|readme\.md/u.test(line),
      ).length;
    };
    expect(await rows(6)).toBeGreaterThan(await rows(2));
  });
});
