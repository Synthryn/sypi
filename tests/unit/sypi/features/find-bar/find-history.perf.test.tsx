import { afterEach, expect, it, vi } from "vitest";
import type * as Search from "../../../../../apps/sypi/src/features/find-bar/search.ts";
import { FIND_OPEN } from "../../../../../apps/sypi/src/features/find-bar/index.tsx";
import { live, mountFind, StoredHistory } from "./find-fixture.tsx";

/** Texts the matcher walked: the work a search does, whatever the machine's speed. */
const scanned = vi.hoisted(() => ({ texts: 0 }));
vi.mock("../../../../../apps/sypi/src/features/find-bar/search.ts", async (original) => {
  const real = await original<typeof Search>();
  return {
    ...real,
    compile: (...args: Parameters<typeof real.compile>) => {
      const matcher = real.compile(...args);
      return (
        matcher && {
          ...matcher,
          ranges: (text: string) => {
            scanned.texts += 1;
            return matcher.ranges(text);
          },
        }
      );
    },
  };
});

let mounted: Awaited<ReturnType<typeof mountFind>> | undefined;
afterEach(async () => {
  await mounted?.view.unmount();
  mounted = undefined;
});

it("opens, searches while typing and steps through 10,000 messages without re-reading them", async () => {
  const t = await mountFind(new StoredHistory(0), 0);
  mounted = t;
  t.client.push(
    ...Array.from({ length: 10_000 }, (_, i) =>
      live(`p${i}`, i % 2_500 === 7 ? `special banana ${i}` : `message number ${i}`),
    ).flat(),
  );
  t.client.flush();
  await t.settle();
  await t.actions.run(FIND_OPEN);
  await t.settle();
  for (const letter of "banana") {
    await t.view.user.keyboard(letter);
    await t.settle();
  }
  expect(t.view.frame()).toContain("4 of 4");
  await t.view.user.keyboard("{Enter}");
  await t.settle();
  expect(t.view.frame()).toContain("1 of 4");
  // "b" and "ba" may each walk every message; re-reading all of them per keystroke would be 60,000.
  // The rest of the room is for the highlights the transcript draws on screen.
  expect(scanned.texts).toBeGreaterThanOrEqual(10_000);
  expect(scanned.texts).toBeLessThan(30_000);
});
