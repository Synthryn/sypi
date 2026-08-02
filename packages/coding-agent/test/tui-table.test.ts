import { visibleWidth } from "@synthryn/sypi-tui";
import { describe, expect, it } from "vitest";
import { tuiComponent } from "../src/core/tui/component.ts";
import { legacySpan, type Foreground } from "../src/core/tui/span.ts";
import { dottedLeaders, table } from "../src/core/tui/table.ts";

const plain: Foreground = (_color, text) => text;
const color: Foreground = (role, text) =>
  role === "error" ? `\x1b[31m${text}\x1b[39m` : text;

describe("core/tui/table", () => {
  it("aligns auto-sized headers and cells", () => {
    expect(
      table(
        {
          columns: [{ header: "key" }, { header: "value" }],
          rows: [
            ["a", "1"],
            ["long", "22"],
          ],
        },
        plain,
      )(20),
    ).toEqual(["key  value", "a    1", "long 22"]);
  });

  it("uses grow columns without crossing the live width", () => {
    const lines = table(
      {
        columns: [
          { header: "name", size: 6 },
          { header: "note", size: "grow" },
        ],
        rows: [["agent", "x".repeat(80)]],
      },
      plain,
    )(24);
    expect(lines[1]).toContain("…");
    for (const line of lines) expect(visibleWidth(line)).toBeLessThanOrEqual(24);
  });

  it("renders a named empty state", () => {
    expect(
      table({ columns: [{ header: "name" }], rows: [], empty: "agents: none" }, plain)(20),
    ).toEqual(["agents: none"]);
  });

  it("collapses into labelled rows below the configured width", () => {
    expect(
      table(
        {
          columns: [{ header: "name" }, { header: "role" }],
          rows: [["a", "builder"]],
          collapseBelow: 30,
        },
        plain,
      )(20),
    ).toEqual(["name a", "role builder"]);
  });

  it("preserves legacy span colors through cell rendering", () => {
    const lines = table(
      { columns: [{ header: "state" }], rows: [[legacySpan("error", "bad")]] },
      color,
    )(20);
    expect(lines[1]).toBe("\x1b[31mbad\x1b[39m");
  });

  it("stays width-safe when mounted with wide content", () => {
    const component = tuiComponent({
      render: table(
        {
          columns: [
            { header: "漢 label" },
            { header: "value", size: "grow" },
          ],
          rows: [["漢漢 item", "some longer value text"]],
          collapseBelow: 24,
        },
        plain,
      ),
    });
    for (const width of [20, 40, 60]) {
      component.invalidate();
      for (const line of component.render(width)) {
        expect(visibleWidth(line)).toBeLessThanOrEqual(width);
      }
    }
  });
});

describe("core/tui/dottedLeaders", () => {
  it("fills the row while keeping the value flush right", () => {
    const [line] = dottedLeaders([{ label: "cpu", value: "42%" }], plain)(20);
    expect(line).toBe(`cpu ${".".repeat(12)} 42%`);
    expect(visibleWidth(line ?? "")).toBe(20);
  });

  it("indents nested labels and truncates them before values", () => {
    const [line] = dottedLeaders(
      [{ label: "a-very-long-label", value: "12", depth: 1 }],
      plain,
      { indent: 2 },
    )(16);
    expect(line).toContain("…");
    expect(line?.endsWith("12")).toBe(true);
    expect(visibleWidth(line ?? "")).toBeLessThanOrEqual(16);
  });
});
