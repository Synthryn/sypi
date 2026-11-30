import { afterEach, expect, it } from "vitest";
import { csv, json, WRITE_LIMIT } from "../src/exports.ts";
import type { Filter } from "../src/query.ts";
import { DAY, DAY_MS, rig } from "./harness.ts";

const boxes: ReturnType<typeof rig>[] = [];
afterEach(() => boxes.splice(0).forEach((box) => box.remove()));
const make = () => {
  const box = rig();
  boxes.push(box);
  return box;
};
const all: Filter = { span: "all", model: "", project: "" };
const columns = (line: string) => line.split(",").length;

it("CSV has one header and every row has the same columns", () => {
  const box = make();
  box.usage({ model: "big", input: 100, output: 20, costUsd: 0.25 });
  box.event("tool.finished", {
    tool: { name: "edit", outcome: "completed", durationMs: 7, files: 1, lines: 3 },
  });
  box.event("approval.waiting", { relatedId: "a", outcome: "pending" });
  box.advance(500);
  box.event("approval.resolved", { relatedId: "a" });
  const { text, dropped } = csv(box.store, all, DAY + 500, false);
  const lines = text.trimEnd().split("\n");
  expect(dropped).toBe(0);
  expect(lines[0]).toMatch(/^day,project,kind,name,count,failed,refused,input_tokens/u);
  expect(lines.length).toBeGreaterThan(1);
  for (const line of lines) expect(columns(line)).toBe(columns(lines[0] as string));
  expect(lines).toContain("2026-11-28,sypi,model,big,1,0,0,100,20,0,0,0.250000,0,0");
  expect(lines).toContain("2026-11-28,sypi,tool,edit,1,0,0,0,0,0,0,0,7,7");
  expect(lines).toContain("2026-11-28,sypi,approval,answer-time,1,0,0,0,0,0,0,0,500,500");
  expect(lines).toContain("2026-11-28,sypi,work,lines,3,0,0,0,0,0,0,0,0,0");
});

it("a model name that starts a formula or holds a comma cannot do harm in a spreadsheet", () => {
  const box = make();
  box.usage({ model: '=HYPERLINK("x")', input: 1 });
  box.usage({ model: "a,b", input: 1 });
  const { text } = csv(box.store, all, DAY, false);
  expect(text).toContain(`"'=HYPERLINK(""x"")"`);
  expect(text).toContain('"a,b"');
});

it("the filter keeps its period, project and model", () => {
  const box = make();
  box.usage({ model: "keep", input: 1 });
  box.usage({ model: "drop", input: 1 });
  box.advance(-30 * DAY_MS);
  box.usage({ model: "keep", input: 1 });
  box.advance(30 * DAY_MS);
  const week = csv(box.store, { span: "week", model: "keep", project: "sypi" }, DAY, false).text;
  expect(week).toContain(",model,keep,");
  expect(week).not.toContain(",model,drop,");
  expect(week.match(/,model,keep,/gu)).toHaveLength(1);
  expect(
    csv(box.store, { span: "week", model: "", project: "other" }, DAY, false)
      .text.trim()
      .split("\n"),
  ).toHaveLength(1);
});

it("exports are cut to the newest days that fit one approved write", () => {
  const box = make();
  for (let day = 0; day < 120; day++) {
    for (let m = 0; m < 6; m++)
      box.usage({ model: `model-number-${m}`, input: 1234567, output: 7654321, costUsd: 1.5 });
    box.advance(DAY_MS);
  }
  const now = box.at();
  for (const made of [csv(box.store, all, now, false), json(box.store, all, now, false)]) {
    expect(made.text.length).toBeLessThanOrEqual(WRITE_LIMIT);
    expect(made.dropped).toBeGreaterThan(0);
  }
  const first = csv(box.store, all, now, false).text.split("\n")[1] as string;
  expect(first.startsWith("2027-")).toBe(true);
  expect(csv(box.store, all, now, false).text).toContain("2027-03-27");
});

it("JSON is parseable and carries the filter and the days", () => {
  const box = make();
  box.usage({ model: "big", input: 5 });
  const parsed = JSON.parse(json(box.store, { ...all, span: "week" }, DAY, false).text);
  expect(parsed.filter).toEqual({ span: "week", model: "", project: "" });
  expect(parsed.days[0]).toMatchObject({ day: "2026-11-28", project: "sypi" });
  expect(parsed.days[0].bucket.req.big.input).toBe(5);
});
