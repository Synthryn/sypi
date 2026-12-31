import { expect, it, vi } from "vitest";
import { installLiveClock, waiting } from "./live-client.tsx";

installLiveClock();

it("moves in the palette and runs what is chosen in it while an approval waits", async () => {
  const t = await waiting({ columns: 110, rows: 36 });
  const settled = async (): Promise<void> => {
    await vi.advanceTimersByTimeAsync(500);
    await t.settle();
  };
  await t.view.user.keyboard("{Control>}k{/Control}");
  await settled();
  // The first row is Help, the second Hotkeys.
  await t.view.user.keyboard("{ArrowDown}");
  await settled();
  await t.view.user.keyboard("{Enter}");
  await settled();
  expect(t.view.frame()).not.toContain("Narrow with @commands");
  expect(t.view.frame()).toContain("Search keys");
  expect(t.view.frame()).toContain("Permission needed");
});
