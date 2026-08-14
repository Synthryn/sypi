import { type RenderContext, type RenderedRegion, visibleWidth } from "@synthryn/sypi-tui";
import { describe, expect, it, vi } from "vitest";
import { AsyncStateView } from "../src/core/tui/async-state.ts";
import { Table } from "../src/core/tui/table.ts";
import { Tree } from "../src/core/tui/tree.ts";

function regionsInto(regions: RenderedRegion[], row = 0, column = 0): RenderContext {
  return {
    publish: (region): void => {
      regions.push({ ...region, row: row + region.row, column: column + region.column });
    },
    offset: (rows, columns = 0): RenderContext =>
      regionsInto(regions, row + rows, column + columns),
  };
}

describe("core/tui component library", () => {
  it("renders and navigates a width-safe table", () => {
    const onSelect =
      vi.fn<
        (selection: {
          readonly row: { readonly id: number; readonly name: string };
          readonly index: number;
        }) => void
      >();
    const table = new Table({
      columns: [
        {
          id: "id",
          header: "ID",
          size: 4,
          align: "right",
          render: (row: { id: number }) => String(row.id),
        },
        { id: "name", header: "Name", size: "grow", render: (row) => row.name },
      ],
      rows: [
        { id: 1, name: "alpha" },
        { id: 2, name: "beta" },
        { id: 3, name: "gamma" },
      ],
      onSelect,
      onCancel: vi.fn<() => void>(),
      legend: "enter select · esc close",
    });
    const regions: RenderedRegion[] = [];

    table.renderViewport(24, 4, regionsInto(regions));
    table.handleInput("\x1b[B");
    table.handleInput("\r");

    expect(table.activeIndex).toBe(1);
    expect(onSelect).toHaveBeenCalledWith({ row: { id: 2, name: "beta" }, index: 1 });
    expect(regions).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: "table-row-1" })]),
    );
    expect(
      regions
        .filter((region) => region.id.startsWith("table-row-"))
        .every((region) => region.activateOnRelease),
    ).toBe(true);
    const scrollTable = new Table({
      columns: [{ id: "name", header: "Name", size: "grow", render: (row) => row.name }],
      rows: [{ name: "alpha" }, { name: "beta" }, { name: "gamma" }],
    });
    const scrollRegions: RenderedRegion[] = [];
    scrollTable.renderViewport(24, 4, regionsInto(scrollRegions));
    scrollRegions
      .find((region) => region.id === "table-row-0")
      ?.handlePointer({
        kind: "scroll",
        column: 0,
        row: 0,
        delta: 1,
      });
    expect(scrollTable.activeIndex).toBe(1);
    for (const width of [1, 7, 24, 80]) {
      for (const line of table.render(width)) expect(visibleWidth(line)).toBeLessThanOrEqual(width);
    }

    const defaultLegendTable = new Table({
      columns: [
        { id: "name", header: "Name", size: "grow", render: (row: { name: string }) => row.name },
      ],
      rows: [{ name: "alpha" }],
    });
    expect(defaultLegendTable.renderViewport(80, 4).join("\n")).toContain("enter/click select");
  });

  it("keeps an empty table useful and exposes cancellation", () => {
    const onCancel = vi.fn<() => void>();
    const table = new Table({ columns: [], emptyState: "no environments", onCancel });
    expect(table.renderViewport(20, 2).join("\n")).toContain("no environments");
    table.cancelClaim.settle({ kind: "keyboard", data: "\x1b" });
    expect(onCancel).toHaveBeenCalledOnce();
  });

  it("expands, collapses, selects, and preserves tree hierarchy", () => {
    const onSelect =
      vi.fn<
        (selection: {
          readonly node: { readonly id: string };
          readonly value: string | undefined;
        }) => void
      >();
    const tree = new Tree({
      nodes: [
        {
          id: "root",
          label: "root",
          expanded: true,
          children: [{ id: "child", label: "child", value: "child" }],
        },
        { id: "leaf", label: "leaf", value: "leaf", disabled: true },
      ],
      onSelect,
      onCancel: vi.fn<() => void>(),
    });

    expect(tree.render(30).join("\n")).toContain("[-] root");
    tree.handleInput("\x1b[B");
    tree.handleInput("\x1b[D");
    expect(tree.activeIndex).toBe(0);
    tree.handleInput("\x1b[C");
    tree.handleInput("\r");
    expect(onSelect).toHaveBeenCalledWith(
      expect.objectContaining({ node: expect.objectContaining({ id: "child" }), value: "child" }),
    );

    tree.setSelectedIndex(2);
    tree.handleInput("\r");
    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  it("renders deterministic async states and retries errors through keyboard and pointer", () => {
    const onRetry = vi.fn<() => void>();
    const view = new AsyncStateView<string>({
      state: { status: "loading", message: "syncing", progress: 42, tick: 2 },
      onRetry,
    });
    expect(view.render(24)[0]).toContain("syncing");
    expect(view.render(24)[0]).toContain("42%");

    view.setState({ status: "error", message: "network unavailable" });
    const regions: RenderedRegion[] = [];
    const lines = view.renderViewport(24, 3, regionsInto(regions));
    expect(lines[0]).toContain("network unavailable");
    expect(regions[0]).toEqual(expect.objectContaining({ clickOnly: true }));
    view.handleInput("r");
    regions[0]?.handlePointer({ kind: "activate", column: 0, row: 0 });
    expect(onRetry).toHaveBeenCalledTimes(2);

    view.setState({ status: "success", value: "ready" });
    expect(view.render(24)).toEqual(["ready"]);
  });
});
