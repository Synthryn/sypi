import { describe, expect, it } from "vitest";
import { hasMarkers, parse, pick } from "../src/markers.ts";

const two = "a\n<<<<<<< HEAD\nours1\nours2\n=======\ntheirs1\n>>>>>>> side\nz\n";

describe("parse", () => {
  it("reads sides, labels and lines of one conflict", () => {
    const { hunks } = parse(two);
    expect(hunks).toHaveLength(1);
    expect(hunks[0]).toMatchObject({
      number: 1,
      from: 1,
      to: 6,
      oursLabel: "HEAD",
      theirsLabel: "side",
      ours: ["ours1", "ours2"],
      theirs: ["theirs1"],
      base: undefined,
    });
  });

  it("reads the base section of a diff3 conflict", () => {
    const { hunks } = parse("<<<<<<< HEAD\nA\n||||||| abc123\nB\n=======\nC\n>>>>>>> side\n");
    expect(hunks[0]).toMatchObject({
      ours: ["A"],
      base: ["B"],
      baseLabel: "abc123",
      theirs: ["C"],
    });
  });

  it("finds several conflicts, empty sides and longer markers", () => {
    const { hunks } = parse(
      "<<<<<<< HEAD\n=======\nx\n>>>>>>> s\nmid\n<<<<<<<<<< HEAD\ny\n==========\n>>>>>>>>>> s\n",
    );
    expect(hunks.map((h) => [h.ours, h.theirs])).toEqual([
      [[], ["x"]],
      [["y"], []],
    ]);
  });

  it("keeps a CRLF file's carriage returns on its lines", () => {
    const parsed = parse("<<<<<<< HEAD\r\na\r\n=======\r\nb\r\n>>>>>>> s\r\n");
    expect(parsed.crlf).toBe(true);
    expect(parsed.hunks[0]?.ours).toEqual(["a\r"]);
    expect(parsed.hunks[0]?.theirsLabel).toBe("s");
  });

  it("refuses markers that are unterminated, nested or out of order", () => {
    expect(() => parse("<<<<<<< HEAD\na\n=======\nb\n")).toThrow(/no closing marker/u);
    expect(() => parse("<<<<<<< HEAD\n<<<<<<< HEAD\n")).toThrow(/nested/u);
    expect(() => parse("<<<<<<< HEAD\na\n>>>>>>> s\n")).toThrow(/malformed/u);
  });

  it("leaves an ordinary ======= line outside a conflict alone", () => {
    expect(parse("Title\n=======\ntext\n").hunks).toHaveLength(0);
    expect(hasMarkers("Title\n=======\ntext\n")).toBe(false);
    expect(hasMarkers(two)).toBe(true);
  });
});

describe("pick", () => {
  const [hunk] = parse(two).hunks;
  if (!hunk) throw new Error("fixture has a conflict");
  it("returns the side, both orders, or the typed text with the file's line ends", () => {
    expect(pick(hunk, "ours", undefined, false)).toEqual(["ours1", "ours2"]);
    expect(pick(hunk, "theirs", undefined, false)).toEqual(["theirs1"]);
    expect(pick(hunk, "both", undefined, false)).toEqual(["ours1", "ours2", "theirs1"]);
    expect(pick(hunk, "both-theirs-first", undefined, false)).toEqual([
      "theirs1",
      "ours1",
      "ours2",
    ]);
    expect(pick(hunk, "text", "x\ny\n", true)).toEqual(["x\r", "y\r"]);
    expect(pick(hunk, "text", "", false)).toEqual([]);
  });
});
