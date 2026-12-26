import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { TWO_HUNKS, mountReview, type MountedReview } from "./harness.tsx";

let mounted: MountedReview | undefined;
let home: string | undefined;
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
  if (home !== undefined) rmSync(home, { recursive: true, force: true });
});

const EDITS = [["c1", { path: "src/app.ts", diff: TWO_HUNKS }]] as const;

describe("review marks", () => {
  it("keeps the kept and reverted marks over a restart and tells the agent about a revert", async () => {
    home = mkdtempSync(join(tmpdir(), "review-home-"));
    const files = { "src/app.ts": "keep one\nnew alpha\nkeep two\n" };
    mounted = await mountReview(EDITS, { home, files, annotate: true });
    await mounted.open();
    await mounted.keys("r");
    await mounted.keys("r");
    await mounted.keys("j");
    await mounted.keys("y");
    expect(mounted.fakes.notes).toHaveLength(1);
    expect(JSON.parse(mounted.fakes.notes[0] ?? "")).toMatchObject({
      target: { where: "src/app.ts" },
    });
    await mounted.unmount();
    mounted = await mountReview(EDITS, { home, files });
    await mounted.open();
    expect(mounted.flat()).toMatch(/Change 1 of 2 ▐Reverted▌/u);
    expect(mounted.flat()).toContain("1 of 2 changes kept");
  });
});
