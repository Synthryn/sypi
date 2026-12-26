import { describe, expect, it } from "vitest";
import { createCorpus } from "../../../../../apps/sypi/src/features/find-bar/corpus.ts";
import {
  createSearcher,
  locate,
  type Result,
} from "../../../../../apps/sypi/src/features/find-bar/searcher.ts";
import { query, session, turn } from "./searcher-fixture.ts";

const answered = (result: Result | "slow" | undefined): Result => {
  if (result === undefined || result === "slow") throw new Error(`no result: ${result}`);
  return result;
};

describe("corpus and searcher", () => {
  it("counts matches in message text and in tool call arguments and output, in order", () => {
    const client = session(
      4,
      (n) => `needle ${n} needle`,
      (n) => n === 2,
    );
    const segments = createCorpus().segments(client.get(), true);
    const found = answered(createSearcher().run(segments, query("needle"), 1000));
    // 4 messages x 2, plus the tool call's input and output once each.
    expect(found.total).toBe(10);
    expect(found.hits.map((hit) => hit.segment.id)).toEqual([
      "b0",
      "b1",
      "b2",
      "t2:in",
      "t2:out",
      "b3",
    ]);
    const place = locate(found.hits, 7);
    expect(place?.hit.segment.id).toBe("t2:out");
    expect(createCorpus().segments(client.get(), false)).toHaveLength(4);
  });

  it("an unchanged message keeps its segments when another one arrives", () => {
    const client = session(3, (n) => `text ${n}`);
    const corpus = createCorpus();
    const before = corpus.segments(client.get(), true);
    client.push(...turn(3, "text 3"));
    client.flush();
    const after = corpus.segments(client.get(), true);
    expect(after).toHaveLength(4);
    expect(after.slice(0, 3).filter((segment, at) => segment !== before[at])).toEqual([]);
  });

  it("an invalid expression is reported, not thrown", () => {
    const client = session(1, () => "x");
    const segments = createCorpus().segments(client.get(), true);
    expect(createSearcher().run(segments, query("(", { regex: true }), 10)).toBeUndefined();
  });

  it("an expression that backtracks without end is stopped, and the next search works", () => {
    const client = session(2, () => `${"a".repeat(40)}!`);
    const segments = createCorpus().segments(client.get(), true);
    const searcher = createSearcher();
    expect(searcher.run(segments, query("(a+)+$", { regex: true }), 10)).toBe("slow");
    expect(answered(searcher.run(segments, query("a!", { regex: true }), 10)).total).toBe(2);
  });

  it("stops counting at the limit and says so", () => {
    const client = session(50, () => "a a a a");
    const segments = createCorpus().segments(client.get(), true);
    const found = answered(createSearcher().run(segments, query("a"), 20));
    expect(found.total).toBe(20);
    expect(found.capped).toBe(true);
  });

  it("extending a query over a long session keeps the counts exact", () => {
    const client = session(
      2_000,
      (n) => `message number ${n} about ${n % 7 === 0 ? "needles" : "hay"}`,
    );
    const segments = createCorpus().segments(client.get(), true);
    const searcher = createSearcher();
    const wide = answered(searcher.run(segments, query("n"), 1_000_000));
    let narrow = wide;
    for (const text of ["ne", "nee", "need", "needl", "needle"]) {
      narrow = answered(searcher.run(segments, query(text), 1_000_000));
    }
    expect(wide.total).toBeGreaterThan(narrow.total);
    expect(narrow.total).toBe(Math.ceil(2_000 / 7));
  });
});
