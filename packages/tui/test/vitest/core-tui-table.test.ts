import { describe, expect, it } from "vitest";
import type { Fg } from "../../../../core/card.ts";
import { span, tuiComponent } from "../../../../core/tui/index.ts";
import { dottedLeaders, table } from "../../../../core/tui/table.ts";
import { visibleWidth } from "../../../../core/width.ts";

const RED = "\x1b[31m";
const RESET = "\x1b[39m";
const plain: Fg = (_color, text) => text;
const color: Fg = (c, text) => (c === "error" ? `${RED}${text}${RESET}` : text);

describe("core/tui table", () => {
  it("draws a header row then body rows with columns aligned", () => {
    const out = table(
      {
        columns: [{ header: "k" }, { header: "v" }],
        rows: [
          ["a", "1"],
          ["bb", "22"],
        ],
      },
      plain,
    )(20);
    expect(out).toEqual(["k  v", "a  1", "bb 22"]);
  });

  it("auto-sizes each column to the widest of its header and cells", () => {
    const out = table(
      { columns: [{ header: "id" }, { header: "x" }], rows: [["longvalue", "y"]] },
      plain,
    )(40);
    // col0 auto width = 9 (longvalue), so the header pads to 9 before col1.
    expect(out[0]).toBe(`id${" ".repeat(8)}x`);
    expect(out[1]).toBe(`longvalue y`);
  });

  it("gives a grow column the leftover width and truncates over-wide cells", () => {
    const out = table(
      {
        columns: [
          { header: "name", size: 6 },
          { header: "note", size: "grow" },
        ],
        rows: [["agent", "x".repeat(80)]],
      },
      plain,
    )(24);
    for (const line of out) expect(visibleWidth(line)).toBeLessThanOrEqual(24);
    expect(out[1]).toContain("…");
  });

  it("renders the named empty state when there are no rows", () => {
    const out = table(
      { columns: [{ header: "k" }], rows: [], empty: "roster: no agents" },
      plain,
    )(30);
    expect(out).toEqual(["roster: no agents"]);
  });

  it("degrades to per-row header/value pairs below collapseBelow", () => {
    const out = table(
      {
        columns: [{ header: "name" }, { header: "role" }],
        rows: [
          ["a", "builder"],
          ["b", "review"],
        ],
        collapseBelow: 30,
      },
      plain,
    )(20);
    expect(out).toEqual(["name a", "role builder", "", "name b", "role review"]);
  });

  it("preserves cell colour through rendering", () => {
    const out = table({ columns: [{ header: "s" }], rows: [[span("error", "bad")]] }, color)(20);
    expect(out[1]).toBe(`${RED}bad${RESET}`);
  });

  it("never over-runs 20/40/60 columns mounted through the boundary", () => {
    const component = tuiComponent({
      build: table(
        {
          columns: [
            { header: "漢 label" },
            { header: "value", size: "grow" },
            { header: "n", align: "right" },
          ],
          rows: [
            ["漢漢 item", "some longer value text here", "9,999"],
            ["x", "y", "1"],
          ],
          collapseBelow: 24,
        },
        plain,
      ),
    });
    for (const width of [20, 40, 60]) {
      component.invalidate();
      for (const line of component.render(width)) {
        expect(visibleWidth(line), `width ${width}: ${JSON.stringify(line)}`).toBeLessThanOrEqual(
          width,
        );
      }
    }
  });
});

describe("core/tui dottedLeaders", () => {
  it("right-aligns the value with a dotted leader filling the gap", () => {
    const out = dottedLeaders([{ label: "cpu", value: "42%" }], plain)(20);
    expect(out).toEqual([`cpu ${".".repeat(12)} 42%`]);
    expect(visibleWidth(out[0] ?? "")).toBe(20);
  });

  it("indents a nested row by depth", () => {
    const out = dottedLeaders([{ label: "sub", value: "3", depth: 1 }], plain, { indent: 2 })(20);
    expect(out[0]?.startsWith("  sub ")).toBe(true);
  });

  it("truncates the label first, keeping the value flush right", () => {
    const out = dottedLeaders([{ label: "a-very-long-label-name", value: "12" }], plain)(20);
    const line = out[0] ?? "";
    expect(visibleWidth(line)).toBeLessThanOrEqual(20);
    expect(line).toContain("…");
    expect(line.endsWith("12")).toBe(true);
  });

  it("renders the named empty state with no rows", () => {
    expect(dottedLeaders([], plain, { empty: "usage: no items" })(20)).toEqual(["usage: no items"]);
  });

  it("stays within 20/40/60 columns", () => {
    const build = dottedLeaders(
      [
        { label: "context window", value: "128,000" },
        { label: "used", value: "12,345", depth: 1 },
      ],
      plain,
    );
    for (const width of [20, 40, 60]) {
      for (const line of build(width)) expect(visibleWidth(line)).toBeLessThanOrEqual(width);
    }
  });
});
