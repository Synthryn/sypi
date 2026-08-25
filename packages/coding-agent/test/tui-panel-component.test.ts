import { type RenderContext, type RenderedRegion, visibleWidth } from "@synthryn/sypi-tui";
import { describe, expect, it, vi } from "vitest";
import { panel, panelComponent } from "../src/core/tui/panel.ts";
import { span, type BoundTheme } from "../src/core/tui/span.ts";

const identityTheme: Pick<BoundTheme, "fg" | "bg"> = {
  fg: (_color, text) => text,
  bg: (_color, text) => text,
};

const ansiTheme: Pick<BoundTheme, "fg" | "bg"> = {
  fg: (_color, text) => `\x1b[36m${text}\x1b[39m`,
  bg: (_color, text) => `\x1b[44m${text}\x1b[49m`,
};

function renderContext(
  regions: Array<RenderedRegion & { readonly column: number; readonly row: number }>,
  rowOffset = 0,
  columnOffset = 0,
): RenderContext {
  return {
    publish: (region) => {
      regions.push({
        ...region,
        column: columnOffset + region.column,
        row: rowOffset + region.row,
      });
    },
    offset: (rows, columns = 0) => renderContext(regions, rowOffset + rows, columnOffset + columns),
  };
}

describe("core/tui panel", () => {
  it("composes semantic title, status, body, and footer chrome", () => {
    const lines = panel({
      title: "workers",
      status: span("success", "ready"),
      body: ["one active"],
      footer: "enter inspect · esc close",
      theme: identityTheme,
    })(48);

    expect(lines).toHaveLength(3);
    expect(lines[0]).toContain("workers");
    expect(lines[0]).toContain("ready");
    expect(lines[1]).toContain("one active");
    expect(lines[2]).toContain("enter inspect · esc close");
    for (const line of lines) expect(visibleWidth(line)).toBe(48);
  });

  it("supports a responsive legend and offsets dynamic content into the frame", () => {
    const regions: Array<RenderedRegion & { readonly column: number; readonly row: number }> = [];
    const build = panel({
      title: "choices",
      content: (width, context) => {
        context?.publish({
          id: "choice",
          column: 1,
          row: 0,
          width: 4,
          height: 1,
          handlePointer: () => {},
        });
        return [`content:${width}`];
      },
      legend: (width) => [width < 20 ? "esc close" : "enter select · esc close"],
      theme: identityTheme,
    });

    const narrow = build(20, renderContext(regions));
    const wide = build(40);
    expect(narrow.join("\n")).toContain("content:16");
    expect(narrow.at(-1)).toContain("esc close");
    expect(wide.at(-1)).toContain("enter select · esc close");
    expect(regions).toEqual([
      expect.objectContaining({ id: "choice", column: 3, row: 1, width: 4, height: 1 }),
    ]);
  });

  it("renders exactly at tiny and fractional widths without unsafe geometry", () => {
    const build = panel({
      title: "a very long title",
      status: "busy",
      body: ["a very long body", "界界界"],
      footer: "enter open",
      theme: identityTheme,
    });

    for (const requested of [Number.NaN, -4, 0, 1, 2, 3, 4, 7.9, 20]) {
      const width = Number.isFinite(requested) ? Math.max(1, Math.floor(requested)) : 1;
      for (const line of build(requested)) expect(visibleWidth(line)).toBe(width);
    }
  });

  it("truncates long styled content and paints the complete surface", () => {
    const open = "\x1b[48;5;236m";
    const close = "\x1b[49m";
    const lines = panel({
      title: span("accent", "long styled panel title"),
      status: span("success", "complete"),
      body: [[span("error", "界界界界界界"), " trailing content"]],
      footer: "a footer that cannot fit at this width",
      theme: ansiTheme,
      surfaceBackground: (line) => `${open}${line}${close}`,
    })(18);

    expect(lines[1]).toContain("…");
    expect(lines.at(-1)).not.toContain("a footer that cannot fit at this width");
    for (const line of lines) {
      expect(line.startsWith(open)).toBe(true);
      expect(line.endsWith(close)).toBe(true);
      expect(visibleWidth(line)).toBe(18);
    }
  });
});

describe("core/tui panelComponent", () => {
  it("caches by state, invalidates, and forwards input and disposal", () => {
    let state = "idle";
    const render = vi.fn<(width: number) => string[]>((width) => [`${state}:${"x".repeat(width)}`]);
    const handleInput = vi.fn<(data: string) => void>();
    const dispose = vi.fn<() => void>();
    const component = panelComponent({
      title: "activity",
      content: render,
      legend: "esc close",
      theme: identityTheme,
      stateKey: () => state,
      handleInput,
      dispose,
    });

    const first = component.render(24);
    expect(component.render(24)).toBe(first);
    expect(render).toHaveBeenCalledTimes(1);
    state = "running";
    component.render(24);
    expect(render).toHaveBeenCalledTimes(2);
    component.invalidate();
    const rebuilt = component.render(24);
    expect(render).toHaveBeenCalledTimes(3);
    for (const line of rebuilt) expect(visibleWidth(line)).toBe(24);

    component.handleInput?.("q");
    component.dispose?.();
    expect(handleInput).toHaveBeenCalledWith("q");
    expect(dispose).toHaveBeenCalledOnce();
  });
});
