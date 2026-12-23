import { expect, it, vi } from "vitest";
import type * as Search from "../../../../../apps/sypi/src/features/find-bar/search.ts";
import { createCorpus } from "../../../../../apps/sypi/src/features/find-bar/corpus.ts";
import { createSearcher } from "../../../../../apps/sypi/src/features/find-bar/searcher.ts";
import { query, session } from "./searcher-fixture.ts";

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

it("a 10,000-message session is searched once, and longer queries rescan only the matches", () => {
  const client = session(
    10_000,
    (n) => `message number ${n} about ${n % 7 === 0 ? "needles" : "hay"}`,
  );
  const corpus = createCorpus();
  const searcher = createSearcher();
  const segments = corpus.segments(client.get(), true);
  expect(segments).toHaveLength(10_000);
  searcher.run(segments, query("n"), 1_000_000);
  expect(scanned.texts).toBe(10_000);
  const typed: number[] = [];
  for (const text of ["ne", "nee", "need", "needl", "needle"]) {
    scanned.texts = 0;
    // Nothing changed, so the corpus hands back what it built before.
    expect(corpus.segments(client.get(), true)).toBe(segments);
    searcher.run(segments, query(text), 1_000_000);
    typed.push(scanned.texts);
  }
  // Every text holds an "n"; only one in seven holds "ne" or more.
  expect(typed).toEqual([10_000, 1_429, 1_429, 1_429, 1_429]);
});
