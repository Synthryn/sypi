import { describe, expect, it } from "vitest";
import {
  applySelection,
  checkSelection,
  describeSelection,
  patchOf,
  readHunks,
  selectionDigest,
  splitHunks,
  type HunkSet,
} from "../../../../packages/runtime/src/service/approval-hunks.ts";

const numbered = (count: number): string[] => Array.from({ length: count }, (_, i) => `line ${i}`);
const join = (lines: readonly string[]): string => `${lines.join("\n")}\n`;

/** Three changes far enough apart to stay three hunks. */
const BEFORE = join(numbered(30));
const changed = numbered(30);
changed[2] = "TWO";
changed[14] = "FOURTEEN";
changed.splice(27, 1);
const AFTER = join(changed);

const pick = (accepted: number[], edits: { hunk: number; text: string }[] = []) => ({
  accepted,
  edits,
});

const split = (before: string, after: string): HunkSet => {
  const set = splitHunks(before, after);
  if (set === undefined) throw new Error("no change");
  return set;
};

describe("splitting a change into hunks", () => {
  it("makes one hunk per distant change and keeps near changes together", () => {
    expect(split(BEFORE, AFTER).hunks).toHaveLength(3);
    const near = numbered(30);
    near[2] = "a";
    near[6] = "b";
    expect(split(BEFORE, join(near)).hunks).toHaveLength(1);
    near[10] = "c";
    expect(split(BEFORE, join(near)).hunks).toHaveLength(1);
  });

  it("is nothing for the same text", () => {
    expect(splitHunks(BEFORE, BEFORE)).toBeUndefined();
  });

  it("draws header lines whose counts match the lines under them", () => {
    const patch = patchOf("a.ts", split(BEFORE, AFTER));
    const shown = readHunks(patch);
    expect(shown.map((hunk) => [hunk.line, hunk.added, hunk.removed])).toEqual([
      [3, 1, 1],
      [15, 1, 1],
      [28, 0, 1],
    ]);
    expect(shown[0]?.newText).toBe("TWO");
    expect(shown[2]?.newText).toBe("");
    expect(patch).toContain("@@ -1,6 +1,6 @@");
    expect(patch).toContain("@@ -25,6 +25,5 @@");
  });
});

describe("applying a selection", () => {
  const set = split(BEFORE, AFTER);

  it("gives the whole change when every hunk is kept, and the original when none is", () => {
    expect(applySelection(set, pick([0, 1, 2]))).toBe(AFTER);
    expect(applySelection(set, pick([]))).toBe(BEFORE);
  });

  it("applies only the kept hunks", () => {
    const only = applySelection(set, pick([1])).split("\n");
    expect(only[2]).toBe("line 2");
    expect(only[14]).toBe("FOURTEEN");
    expect(only).toContain("line 27");
  });

  it("applies exactly the kept hunks, for every subset", () => {
    for (let mask = 0; mask < 8; mask++) {
      const expected = numbered(30);
      if (mask & 1) expected[2] = "TWO";
      if (mask & 2) expected[14] = "FOURTEEN";
      if (mask & 4) expected.splice(27, 1);
      const accepted = [0, 1, 2].filter((index) => mask & (1 << index));
      expect(applySelection(set, pick(accepted))).toBe(join(expected));
    }
  });

  it("puts the typed text in place of an edited hunk, and nothing for an emptied one", () => {
    const typed = applySelection(set, pick([0, 1], [{ hunk: 0, text: "one\nand a half" }]));
    expect(typed.split("\n").slice(1, 5)).toEqual(["line 1", "one", "and a half", "line 3"]);
    const emptied = applySelection(set, pick([0, 2], [{ hunk: 0, text: "" }]));
    expect(emptied.split("\n").slice(1, 3)).toEqual(["line 1", "line 3"]);
  });

  it("round-trips texts with no final newline, CRLF lines and a changed ending", () => {
    for (const [before, after] of [
      ["a\nb\nc", "a\nB\nc"],
      ["a\r\nb\r\n", "a\r\nb2\r\nc\r\n"],
      ["a\n", "a"],
      ["", "x\ny\n"],
      ["x\ny\n", ""],
    ] as const) {
      const one = split(before, after);
      const all = one.hunks.map((_, index) => index);
      expect(applySelection(one, { accepted: all, edits: [] })).toBe(after);
      expect(applySelection(one, { accepted: [], edits: [] })).toBe(before);
    }
  });

  it("finds a change of a few hundred lines and still round-trips all, none and some of its hunks", () => {
    let seed = 7;
    const next = (): number => (seed = (seed * 1103515245 + 12345) & 0x7fffffff);
    const base = numbered(300);
    const edited = base.flatMap((line) => {
      const roll = next() % 40;
      if (roll === 0) return [];
      if (roll === 1) return [line, `${line} extra`];
      return roll === 2 ? [`${line}!`] : [line];
    });
    const big = split(join(base), join(edited));
    expect(big.hunks.length).toBeGreaterThan(3);
    const all = big.hunks.map((_, index) => index);
    expect(applySelection(big, { accepted: all, edits: [] })).toBe(join(edited));
    expect(applySelection(big, { accepted: [], edits: [] })).toBe(join(base));
    const odd = all.filter((index) => index % 2 === 1);
    const mixed = applySelection(big, { accepted: odd, edits: [] });
    expect(mixed).not.toBe(join(base));
    expect(mixed).not.toBe(join(edited));
  });
});

describe("checking a selection", () => {
  it("accepts well-formed ones sorted, and refuses strays", () => {
    expect(checkSelection({ accepted: [2, 0], edits: [{ hunk: 2, text: "x" }] }, 3)).toEqual({
      accepted: [0, 2],
      edits: [{ hunk: 2, text: "x" }],
    });
    for (const bad of [
      { accepted: [3], edits: [] },
      { accepted: [-1], edits: [] },
      { accepted: [1, 1], edits: [] },
      { accepted: [0.5], edits: [] },
      { accepted: [0], edits: [{ hunk: 1, text: "x" }] },
      { accepted: [0], edits: [{ hunk: 0, text: 5 }] },
      {
        accepted: [0],
        edits: [
          { hunk: 0, text: "a" },
          { hunk: 0, text: "b" },
        ],
      },
      { accepted: "0", edits: [] },
      null,
    ])
      expect(checkSelection(bad, 3)).toBeUndefined();
  });
});

describe("naming a selection", () => {
  const base = { accepted: [0, 1], edits: [] };

  it("differs with the replacement, the hunks and the typed text", () => {
    const digest = selectionDigest("sha256:aa", base);
    expect(selectionDigest("sha256:aa", base)).toBe(digest);
    expect(selectionDigest("sha256:bb", base)).not.toBe(digest);
    expect(selectionDigest("sha256:aa", { accepted: [0], edits: [] })).not.toBe(digest);
    expect(selectionDigest("sha256:aa", { ...base, edits: [{ hunk: 1, text: "x" }] })).not.toBe(
      digest,
    );
  });
});

describe("telling the model what was applied", () => {
  it("lists applied, rejected and edited hunks with their lines", () => {
    const text = describeSelection(split(BEFORE, AFTER), {
      accepted: [0, 1],
      edits: [{ hunk: 1, text: "mine" }],
    });
    expect(text).toContain("applied 2 of 3 hunks");
    expect(text).toContain("Applied: #1 (line 3), #2 (line 15).");
    expect(text).toContain("Rejected by the user: #3 (line 28).");
    expect(text).toContain("changed the text of: #2 (line 15)");
  });
});
