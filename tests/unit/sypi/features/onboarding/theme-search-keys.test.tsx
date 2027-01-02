import { describe, expect, it } from "vitest";
import { freshRoot, mountOnboarding } from "./harness.tsx";

/** The theme step, on the dark theme `synthryn`, with `query` typed into its search. */
async function searching(query: string) {
  const m = await mountOnboarding(freshRoot(), undefined, undefined, undefined, {
    columns: 110,
    rows: 44,
  });
  await m.keys("{ArrowRight}".repeat(6));
  await m.view.user.press(m.view.getByText("Search themes"));
  await m.keys(query);
  // The field keeps the arrows for itself; Tab leaves it, and the arrows pick themes again.
  await m.keys("{Tab}");
  expect(m.app.get().themeId).toBe("synthryn");
  /** The theme in use after each of `keys`. */
  const picked = async (...keys: string[]): Promise<string[]> => {
    const seen: string[] = [];
    for (const key of keys) {
      await m.keys(`{${key}}`);
      seen.push(m.app.get().themeId);
    }
    return seen;
  };
  return { ...m, picked };
}

// "i" shows Midnight and GitHub Light; Synthryn, the theme in use, and Paper are hidden.
describe("theme keys with a search typed", () => {
  it.each(["ArrowDown", "ArrowUp"])("%s goes from a hidden theme to a shown one", async (key) => {
    const m = await searching("i");
    expect(await m.picked(key, "ArrowDown", "ArrowUp")).toEqual([
      "midnight",
      "midnight",
      "midnight",
    ]);
  });

  it("crosses the columns between shown themes only", async () => {
    const m = await searching("i");
    expect(await m.picked("ArrowDown", "ArrowRight", "ArrowDown", "ArrowUp", "ArrowLeft")).toEqual([
      "midnight",
      "github-light",
      "github-light",
      "github-light",
      "midnight",
    ]);
  });

  it("changes nothing when no theme matches", async () => {
    const m = await searching("qqq");
    expect(m.frame()).toContain("No themes match");
    expect(await m.picked("ArrowDown", "ArrowUp", "ArrowRight", "ArrowLeft")).toEqual(
      Array(4).fill("synthryn"),
    );
  });
});
