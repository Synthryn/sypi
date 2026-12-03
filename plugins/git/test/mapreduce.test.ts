import { describe, expect, it } from "vitest";
import { condense, parts, MAX_PARTS } from "../src/mapreduce.ts";
import { prompt } from "../src/message.ts";

const file = (name: string, size: number) =>
  `diff --git a/${name} b/${name}\n--- a/${name}\n+++ b/${name}\n@@ -1 +1 @@\n+${"x".repeat(size)}\n`;

describe("large diff summaries", () => {
  it("splits at file boundaries and cuts one oversized file", () => {
    const split = parts(file("a", 3000) + file("b", 3000) + file("c", 9000), 6000);
    expect(split).toHaveLength(3);
    expect(split.every((part) => part.length <= 6000)).toBe(true);
    expect(split[2]).toContain("diff --git a/c");
  });

  it("summarizes above the threshold and leaves a small diff alone", async () => {
    const asked: string[] = [];
    const ask = async (text: string) => (asked.push(text), `changed ${asked.length}`);
    const big = file("a", 5000) + file("b", 5000);
    expect(await condense(big, 100_000, ask)).toBeUndefined();
    expect(asked).toHaveLength(0);
    expect(await condense(big, 8000, ask)).toBe("Part 1: changed 1\nPart 2: changed 2");
    expect(asked).toHaveLength(2);
    expect(asked[1]).toContain("Part 2 of 2");
  });

  it("falls back when a part fails, is empty, or there are too many parts", async () => {
    const big = file("a", 5000) + file("b", 5000);
    expect(
      await condense(big, 8000, async () => {
        throw new Error("offline");
      }),
    ).toBeUndefined();
    expect(await condense(big, 8000, async () => "  ")).toBeUndefined();
    const many = Array.from({ length: MAX_PARTS + 1 }, (_, i) => file(`f${i}`, 5000)).join("");
    expect(await condense(many, 8000, async () => "ok")).toBeUndefined();
  });

  it("labels summaries in the prompt instead of calling them a diff", () => {
    const base = { branch: "b", recent: "r", stat: "s", patch: "Part 1: x", cut: false };
    expect(prompt({ ...base, summarized: true })).toContain("Summaries of the whole diff:");
    expect(prompt(base)).toContain("Diff:");
  });
});
