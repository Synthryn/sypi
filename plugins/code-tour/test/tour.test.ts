import { describe, expect, it, afterEach } from "vitest";
import { configuration } from "../src/config.ts";
import { checkStep, type Step, encode, excerpt, idOf, listTours, parseTour } from "../src/tour.ts";
import { cleanup, folder, LINES, tour } from "./helpers.ts";

afterEach(cleanup);
const step = { file: "a.ts", line: 3, title: "Entry" };
const root = () => folder({ "a.ts": LINES, "d/b.ts": "one\ntwo" });
const at = (file: string, line: number, endLine = line) =>
  parseTour({ title: "T", steps: [{ file, line, endLine, title: "s" }] }).steps[0] as Step;
const s = (line: number, endLine: number) => at("a", line, endLine);

describe("schema", () => {
  it("accepts a tour, defaulting endLine and note, and round-trips its file form", () => {
    const parsed = parseTour({
      title: " T ",
      steps: [step, { ...step, endLine: 5, note: "**x**" }],
    });
    expect(parsed.title).toBe("T");
    expect(parsed.steps[0]).toMatchObject({ line: 3, endLine: 3, note: "" });
    expect(parseTour(JSON.parse(encode(parsed)))).toEqual(parsed);
    expect(encode(parsed)).not.toContain('"endLine": 3');
  });
  it.each([
    [{ title: "T", steps: [] }, "steps"],
    [{ title: "", steps: [step] }, "title"],
    [{ title: "T", steps: [step], extra: 1 }, "unknown “extra”"],
    [{ title: "T", steps: [{ ...step, line: 0 }] }, "steps[0].line"],
    [{ title: "T", steps: [{ ...step, endLine: 2 }] }, "steps[0].endLine"],
    [{ title: "T", steps: [{ ...step, file: "../x" }] }, "inside the workspace"],
    [{ title: "T", steps: [{ ...step, file: "/etc/passwd" }] }, "inside the workspace"],
    [{ title: "T", steps: [step, { ...step, title: "a\nb" }] }, "steps[1].title"],
    [{ title: "T", steps: [{ ...step, note: 4 }] }, "note"],
    [[], "object"],
  ])("rejects %j", (value, why) => {
    expect(() => parseTour(value)).toThrow(why);
  });
  it("makes file stems", () => {
    expect(idOf("How Auth Works!")).toBe("how-auth-works");
    expect(idOf("../x.json")).toBe("x");
    expect(idOf("???")).toBe("");
  });
});

describe("stale detection", () => {
  it("is empty for lines that exist, even the last one", () => {
    expect(checkStep(root(), at("a.ts", 40)).stale).toBe("");
    expect(checkStep(root(), at("d/b.ts", 1, 2)).stale).toBe("");
  });
  it("names a missing file, a start or an end past the file, and a path outside", () => {
    const dir = root();
    expect(checkStep(dir, at("nope.ts", 1)).stale).toBe("Nothing at nope.ts in the workspace.");
    expect(checkStep(dir, at("a.ts", 41)).stale).toContain(
      "has 40 lines; the step starts at line 41",
    );
    expect(checkStep(dir, at("a.ts", 30, 45)).stale).toContain("runs to line 45");
    expect(checkStep(dir, at("d", 1)).stale).toContain("not a regular file");
  });
  it("lists tours with an invalid file as an error entry", () => {
    const dir = folder({
      ".sypi/tours/ok.json": tour([step]),
      ".sypi/tours/bad.json": "{",
      ".sypi/tours/odd.json": JSON.stringify({ title: "T", steps: [] }),
      ".sypi/tours/readme.md": "x",
    });
    const listed = listTours(dir, ".sypi/tours");
    expect(listed.map((item) => item.id)).toEqual(["bad", "odd", "ok"]);
    expect(listed[0]?.error).toBe("Not valid JSON.");
    expect(listed[1]?.error).toContain("steps");
    expect(listed[2]?.tour?.steps).toHaveLength(1);
    expect(listTours(dir, "missing")).toEqual([]);
  });
});

describe("excerpt", () => {
  const lines = LINES.split("\n").slice(0, 40);
  it("marks the range and adds context", () => {
    const out = excerpt(lines, s(10, 11), 16, 2);
    expect(out.text.split("\n")).toEqual(
      [
        "   8 │ line 8",
        "   9 │ line 9",
        "▌ 10 │ line 10",
        "▌ 11 │ line 11",
        "  12 │ line 12",
        "  13 │ line 13",
      ].map((row) => row),
    );
    expect(out.hidden).toBe(0);
  });
  it("stays inside the file and inside the line budget, saying what it cut", () => {
    expect(excerpt(lines, s(1, 1), 16, 3).text.split("\n")).toHaveLength(4);
    const long = excerpt(lines, s(5, 40), 6, 3);
    expect(long.text.split("\n").filter((row) => row.startsWith("▌"))).toHaveLength(6);
    expect(long.text.split("\n")).toHaveLength(6);
    expect(long.hidden).toBe(30);
  });
});

describe("settings", () => {
  it("defaults, validates and normalises", () => {
    expect(configuration(null).toursFolder).toBe(".sypi/tours");
    expect(configuration({ toursFolder: "docs/tours/", excerptLines: 5 })).toMatchObject({
      toursFolder: "docs/tours",
      excerptLines: 5,
    });
    for (const bad of [
      { toursFolder: "../x" },
      { toursFolder: "/abs" },
      { excerptLines: 2 },
      { x: 1 },
      { nextLabel: "" },
    ])
      expect(() => configuration(bad)).toThrow("Invalid code-tour configuration");
  });
});
