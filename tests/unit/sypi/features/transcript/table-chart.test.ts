import { describe, expect, it } from "vitest";
import { chartTables } from "../../../../../apps/sypi/src/features/transcript/table-chart.ts";

const TABLE = "| Quarter | Revenue |\n| --- | ---: |\n| Q1 | $120 |\n| Q2 | 1,180 |\n| Q3 | 240 |";

describe("chartTables", () => {
  it("charts the first numeric column under its table and keeps the prose around it", () => {
    const pieces = chartTables(`Before\n\n${TABLE}\n\nAfter`, 12);
    expect(pieces.map((piece) => piece.kind)).toEqual(["prose", "chart", "prose"]);
    expect(pieces[1]).toMatchObject({
      chart: {
        title: "Revenue",
        points: [
          { label: "Q1", value: 120 },
          { label: "Q2", value: 1180 },
          { label: "Q3", value: 240 },
        ],
      },
    });
    expect(pieces[0]).toMatchObject({ text: `Before\n\n${TABLE}` });
    expect(pieces[2]).toMatchObject({ text: "\nAfter" });
  });

  it.each([
    ["a text column", "| a | b |\n| - | - |\n| x | yes |\n| y | no |"],
    ["a single row", "| a | b |\n| - | - |\n| x | 1 |"],
    ["equal values", "| a | b |\n| - | - |\n| x | 5 |\n| y | 5 |"],
    ["a ragged row", "| a | b |\n| - | - |\n| x | 1 |\n| y |"],
    ["too many rows", `| a | b |\n| - | - |\n${"| x | 1 |\n| y | 2 |\n".repeat(3)}`],
  ])("leaves %s as a table", (_name, table) => {
    expect(chartTables(table, 4)).toEqual([{ kind: "prose", text: table }]);
  });

  it("skips a numeric-looking column of words and charts the next real one", () => {
    const pieces = chartTables(
      "| n | note | cost |\n|---|---|---|\n| a | ok | 3 |\n| b | hi | 9 |",
      12,
    );
    expect(pieces).toHaveLength(2);
    expect(pieces[1]).toMatchObject({ chart: { title: "cost" } });
  });
});

const table = (first: string, second: string): string =>
  `| n | v |\n| - | - |\n| a | ${first} |\n| b | ${second} |`;

describe("chartTables units", () => {
  it("scales K, M and B", () => {
    expect(chartTables(table("900K", "$2M"), 12)[1]).toMatchObject({
      chart: { points: [{ value: 900_000 }, { value: 2_000_000 }] },
    });
    expect(chartTables(table("900M", "1.5B"), 12)[1]).toMatchObject({
      chart: { points: [{ value: 900_000_000 }, { value: 1_500_000_000 }] },
    });
  });

  it.each([
    ["900 ms", "2 s"],
    ["900 KB", "2 MB"],
    ["50%", "70"],
    ["$5", "€7"],
  ])("leaves mixed units %s and %s as a table", (first, second) => {
    expect(chartTables(table(first, second), 12)).toEqual([
      { kind: "prose", text: table(first, second) },
    ]);
  });
});
