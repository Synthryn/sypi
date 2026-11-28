import { expect, it } from "vitest";
import { configuration } from "../src/config.ts";
import { laneCount, layoutLanes } from "../src/lanes.ts";
import type { Commit } from "../src/log.ts";
import { laneText, lanesShown } from "../src/text.ts";

const commit = (hash: string, parents: string[]): Commit => ({
  hash,
  parents,
  author: "a",
  email: "a@x",
  at: 0,
  refs: [],
  subject: hash,
  body: "",
});
const config = configuration({ commitGlyph: "*", mergeGlyph: "M" });
const text = (commits: Commit[]) => {
  const rows = layoutLanes(commits);
  const shown = lanesShown(rows, config);
  return rows.map((row) => laneText(row, shown, config));
};

it("draws a straight history in one lane", () => {
  expect(text([commit("c", ["b"]), commit("b", ["a"]), commit("a", [])])).toEqual(["*", "*", "*"]);
});

it("draws a branch and its merge as connected lanes", () => {
  // M merges feature (F2, F1) into main (B); both grow from A.
  const history = [
    commit("M", ["B", "F2"]),
    commit("F2", ["F1"]),
    commit("F1", ["A"]),
    commit("B", ["A"]),
    commit("A", []),
  ];
  expect(text(history)).toEqual(["M─╮", "│ *", "│ *", "*─┤", "  *"]);
  const rows = layoutLanes(history);
  expect(rows.map((row) => row.lane)).toEqual([0, 1, 1, 0, 1]);
  expect(laneCount(rows)).toBe(2);
});

it("joins a second child into the lane that already waits for their parent", () => {
  const history = [commit("T1", ["P"]), commit("T2", ["P"]), commit("P", [])];
  const rows = layoutLanes(history);
  expect(rows[1]?.lane).toBe(1);
  expect(rows[1]?.forks.map((fork) => fork.lane)).toEqual([0]);
  expect(text(history)).toEqual(["*  ", "├─*", "*  "]);
});

it("keeps a commit with several unseen parents out of its own forks' lanes", () => {
  const rows = layoutLanes([commit("O", ["p", "q", "r"])]);
  const lanes = [rows[0]?.lane, ...(rows[0]?.forks.map((fork) => fork.lane) ?? [])];
  expect(new Set(lanes).size).toBe(3);
});

it("draws a node past the lane limit in the last lane", () => {
  const history = [commit("a", ["x", "y", "z"]), commit("y", []), commit("z", []), commit("x", [])];
  const narrow = configuration({ maxLanes: 2, commitGlyph: "*", mergeGlyph: "M" });
  const rows = layoutLanes(history);
  const shown = lanesShown(rows, narrow);
  expect(shown).toBe(2);
  expect(laneText(rows[2] as (typeof rows)[number], shown, narrow)).toHaveLength(3);
});
