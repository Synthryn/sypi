import { expect, it } from "vitest";
import { createCorpus } from "../../../../../apps/sypi/src/features/find-bar/corpus.ts";
import { createSearcher } from "../../../../../apps/sypi/src/features/find-bar/searcher.ts";
import { query, session } from "./searcher-fixture.ts";

it("a 10,000-message session is searched, extended and re-searched within a generous budget", () => {
  const client = session(
    10_000,
    (n) => `message number ${n} about ${n % 7 === 0 ? "needles" : "hay"}`,
  );
  const corpus = createCorpus();
  const searcher = createSearcher();
  const first = performance.now();
  const segments = corpus.segments(client.get(), true);
  expect(segments).toHaveLength(10_000);
  searcher.run(segments, query("n"), 1_000_000);
  const typed: number[] = [];
  for (const text of ["ne", "nee", "need", "needl", "needle"]) {
    const at = performance.now();
    searcher.run(corpus.segments(client.get(), true), query(text), 1_000_000);
    typed.push(performance.now() - at);
  }
  const total = performance.now() - first;
  // The extensions only rescan the texts that matched the shorter query, so they cost far less
  // than the first scan; the absolute bound is loose enough for a loaded machine.
  expect(Math.max(...typed)).toBeLessThan(500);
  expect(total).toBeLessThan(5000);
});
