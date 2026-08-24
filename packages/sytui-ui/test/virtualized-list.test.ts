import { describe, expect, it } from "vitest";

import {
  createVirtualizedList,
  VirtualizedList,
  type VirtualizedListOptions,
} from "../src/virtualized-list.ts";
import { Text } from "../src/controls.ts";
import { MAX_SCROLL_OFFSET, ScrollArea } from "../src/scroll-area.ts";
import { VirtualizationController } from "@sytui/controllers";
import {
  renderScene,
  type SceneRenderResult,
  type VirtualListDataSource,
  type VirtualListResult,
} from "@sytui/core";
import { projectElement, renderElement, type UIElement } from "@sytui/jsx";
import type { SceneSnapshot } from "@sytui/spec";
import { requireRender } from "./helpers.ts";

interface SourceCalls {
  key: number;
  item: number;
}

function source(count: number, calls: SourceCalls, prefix = "row"): VirtualListDataSource<string> {
  return {
    count,
    getKey: (index) => {
      calls.key += 1;
      return `${prefix}-${index}`;
    },
    getItem: (index) => {
      calls.item += 1;
      return `${prefix} ${index}`;
    },
  };
}

function requireValue<Value>(result: VirtualListResult<Value>): Value {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function projectSurface(element: UIElement): SceneSnapshot {
  const scene = projectElement(element, {
    sessionGeneration: 1n,
    revision: 1n,
    baseRevision: null,
    viewport: { columns: 80, rows: 24 },
  });
  if (!scene.ok) throw new Error(scene.error.code);
  return scene.value;
}

interface RenderedSurface {
  readonly scene: SceneSnapshot;
  readonly result: SceneRenderResult;
}

function renderSurface(
  element: UIElement,
  viewport: { columns: number; rows: number },
): RenderedSurface {
  const projected = projectElement(element, {
    sessionGeneration: 1n,
    revision: 1n,
    baseRevision: null,
    viewport,
  });
  if (!projected.ok) throw new Error(projected.error.code);
  const rendered = renderScene(projected.value, {
    viewport,
    metrics: { now: deterministicClock() },
  });
  if (!rendered.ok) throw new Error(rendered.error.code);
  return { scene: projected.value, result: rendered.value };
}

function deterministicClock(): () => number {
  let reading = 0;
  return () => {
    const current = reading;
    reading += 1;
    return current;
  };
}

function renderShape(surface: RenderedSurface): {
  readonly frameHash: string;
  readonly columns: number;
  readonly rows: number;
  readonly cells: number;
  readonly spans: number;
  readonly sceneNodes: number;
  readonly listItems: number;
} {
  return {
    frameHash: surface.result.frame.frameHash,
    columns: surface.result.frame.columns,
    rows: surface.result.frame.rows,
    cells: surface.result.frame.cells.length,
    spans: surface.result.frame.spans.length,
    sceneNodes: surface.scene.nodes.length,
    listItems: surface.scene.nodes.filter((node) => node.semantics?.role === "listitem").length,
  };
}

function fixedLayoutHeights(scene: SceneSnapshot): number[] {
  const values: number[] = [];
  for (const node of scene.nodes) {
    const height = node.style.layout.height;
    if (height.kind === "cells") values.push(height.value);
  }
  return values;
}

function firstVisiblePlacement(
  surface: RenderedSurface,
  index: number,
): RenderedSurface["result"]["layout"]["placements"][number] | undefined {
  const node = surface.scene.nodes.find(
    (candidate) =>
      candidate.semantics?.role === "listitem" && candidate.semantics.value === String(index),
  );
  return surface.result.layout.placements.find((placement) => placement.id === node?.id);
}

function requireScrollViewport(scene: SceneSnapshot): SceneSnapshot["nodes"][number] {
  const node = scene.nodes.find((candidate) => candidate.kind === "ScrollArea");
  if (node === undefined) throw new Error("missing scroll viewport");
  return node;
}

function expectBoundedRender(surface: RenderedSurface, rowLimit: number): void {
  const shape = renderShape(surface);
  expect(shape.listItems).toBeLessThanOrEqual(rowLimit);
  expect(shape.sceneNodes).toBeLessThanOrEqual(32 + rowLimit * 3);
  expect(shape.cells).toBe(shape.columns * shape.rows);
  expect(surface.result.metrics?.totalMs).toBeGreaterThan(0);
}

function options(
  dataSource: VirtualListDataSource<string>,
  renderCount?: { value: number },
): VirtualizedListOptions<string> {
  return {
    id: "virtualized-results",
    source: dataSource,
    viewport: { columns: 80, rows: 8 },
    overscan: 2,
    label: "results",
    renderItem: (item, context) => {
      if (renderCount !== undefined) renderCount.value += 1;
      return Text({ text: `${context.row.index}:${item}` });
    },
  };
}

describe("VirtualizedList", () => {
  it("keeps 10,000 rows bounded through canonical render paths", () => {
    const calls = { key: 0, item: 0 };
    const renderedRows = { value: 0 };
    const model = createVirtualizedList(options(source(10_000, calls), renderedRows));

    const initial = renderSurface(model.render(), model.list.viewport);
    expectBoundedRender(initial, 10);
    expect(renderShape(initial).listItems).toBe(10);
    expect(calls).toEqual({ key: 10, item: 10 });
    expect(renderedRows.value).toBe(10);
    const list = initial.scene.nodes.find((node) => node.semantics?.role === "list");
    expect(list?.semantics?.relationships).toHaveLength(8);

    const initialRepeat = renderSurface(model.render(), model.list.viewport);
    expect(renderShape(initialRepeat)).toEqual(renderShape(initial));
    expect(calls).toEqual({ key: 10, item: 10 });
    expect(renderedRows.value).toBe(20);

    requireValue(model.scrollTo(5_000));
    const far = renderSurface(model.render(), model.list.viewport);
    expectBoundedRender(far, 12);
    expect(renderShape(far).listItems).toBe(12);
    expect(calls).toEqual({ key: 22, item: 22 });

    requireValue(model.resize({ columns: 40, rows: 4 }));
    const resized = renderSurface(model.render(), model.list.viewport);
    expectBoundedRender(resized, 8);
    expect(renderShape(resized)).toMatchObject({ columns: 40, rows: 4, listItems: 8 });
    expect(calls).toEqual({ key: 30, item: 30 });

    const replacementCalls = { key: 0, item: 0 };
    requireValue(model.update(source(10_000, replacementCalls, "next")));
    const updated = renderSurface(model.render(), model.list.viewport);
    expectBoundedRender(updated, 8);
    expect(renderShape(updated).listItems).toBe(8);
    expect(replacementCalls).toEqual({ key: 8, item: 8 });
  });

  it("materializes a bounded window from 10,000 lazy records", () => {
    const calls = { key: 0, item: 0 };
    const renderedRows = { value: 0 };
    const model = createVirtualizedList(options(source(10_000, calls), renderedRows));

    const initial = requireValue(model.materialize());
    expect(initial.totalCount).toBe(10_000);
    expect(initial.rows).toHaveLength(10);
    expect(initial.start).toBe(0);
    expect(initial.end).toBe(10);
    expect(calls).toEqual({ key: 10, item: 10 });

    const surface = model.render();
    expect(surface.kind).toBe("view");
    expect(renderedRows.value).toBe(10);

    const scrolled = requireValue(model.scrollTo(5_000));
    expect(scrolled.visibleStart).toBe(5_000);
    expect(scrolled.rows).toHaveLength(12);
    expect(calls.key).toBeLessThanOrEqual(22);
    expect(calls.item).toBeLessThanOrEqual(22);
  });

  it("keeps the core window coherent through scroll, resize, and source replacement", () => {
    const calls = { key: 0, item: 0 };
    const model = createVirtualizedList(options(source(10_000, calls)));

    const scrolled = requireValue(model.scrollTo(500));
    expect(scrolled.start).toBe(498);
    expect(scrolled.end).toBe(510);

    const resized = requireValue(model.resize({ columns: 40, rows: 4 }));
    expect(resized.viewport).toEqual({ columns: 40, rows: 4 });
    expect(resized.visibleStart).toBe(500);
    expect(resized.start).toBe(498);
    expect(resized.end).toBe(506);

    const replacementCalls = { key: 0, item: 0 };
    const replaced = requireValue(model.update(source(10_000, replacementCalls, "next")));
    expect(replaced.invalidationReason).toBe("data");
    expect(replaced.rows[0]?.key).toBe("next-498");
    expect(replacementCalls.key).toBe(8);
    expect(replacementCalls.item).toBe(8);
  });

  it("rejects a resize that would exceed the UI materialization cap", () => {
    const model = createVirtualizedList(options(source(10_000, { key: 0, item: 0 })));
    const before = model.list.viewport;

    expect(model.resize({ columns: 80, rows: 513 })).toMatchObject({
      ok: false,
      error: { code: "SYTUI_BOUNDARY_MALFORMED_VALUE" },
    });
    expect(model.list.viewport).toBe(before);
    expect(model.render().props).toMatchObject({
      semantics: {
        role: "status",
        value: "virtualized list update rejected",
      },
    });
  });

  it("renders an actionable diagnostic after a controller rejects a source update", () => {
    const controller = new VirtualizationController({
      itemCount: 100,
      viewportSize: 8,
      overscan: 2,
    });
    const model = createVirtualizedList({
      ...options(source(100, { key: 0, item: 0 })),
      controller,
    });

    expect(model.update(source(99, { key: 0, item: 0 }))).toMatchObject({
      ok: false,
      error: { code: "SYTUI_BOUNDARY_MALFORMED_VALUE" },
    });
    expect(model.render().props).toMatchObject({
      semantics: {
        role: "status",
        value: "virtualized list update rejected",
      },
    });
    expect(model.render().props.semantics).toMatchObject({
      description: "repair the virtualization controller for virtualization.update and retry",
    });
  });

  it("scrolls valid sources beyond the controller item bound", () => {
    const model = createVirtualizedList(options(source(65_537, { key: 0, item: 0 })));

    const scrolled = requireValue(model.scrollTo(1_000));

    expect(model.controller).toBeUndefined();
    expect(scrolled.offset).toBe(1_000);
    expect(scrolled.visibleStart).toBe(1_000);
  });

  it("keeps keyboard and pointer dispatch operational beyond the controller bound", () => {
    const model = createVirtualizedList(options(source(65_544, { key: 0, item: 0 })));

    requireValue(model.dispatch({ kind: "keyboard", key: "ArrowDown" }));
    const pointer = requireValue(
      model.dispatch({ kind: "pointer", gesture: "scroll", delta: 65_535 }),
    );

    expect(model.controller).toBeUndefined();
    expect(pointer.offset).toBe(65_536);
    expect(pointer.visibleStart).toBe(65_536);

    const rendered = renderSurface(model.render(), model.list.viewport);
    const viewport = rendered.scene.nodes.find((node) => node.kind === "ScrollArea");
    expect(viewport?.props).toMatchObject({ offsetRow: 65_536 });
    expect(viewport?.semantics?.value).toBe("row 65536");
    expectBoundedRender(rendered, 12);
    expect(firstVisiblePlacement(rendered, pointer.visibleStart)?.rect).toMatchObject({
      y: 0,
      height: 1,
    });
  });

  it("shares virtualization scroll commands across keyboard and pointer routes", () => {
    const calls = { key: 0, item: 0 };
    const keyboardController = new VirtualizationController({
      itemCount: 10_000,
      viewportSize: 8,
      overscan: 2,
    });
    const keyboardModel = createVirtualizedList({
      ...options(source(10_000, calls)),
      controller: keyboardController,
    });
    const keyboard = requireValue(keyboardModel.dispatch({ kind: "keyboard", key: "ArrowDown" }));
    expect(keyboard.offset).toBe(1);

    const pointerController = new VirtualizationController({
      itemCount: 10_000,
      viewportSize: 8,
      overscan: 2,
    });
    const pointerModel = createVirtualizedList({
      ...options(source(10_000, calls)),
      controller: pointerController,
    });
    const pointer = requireValue(
      pointerModel.dispatch({ kind: "pointer", gesture: "scroll", delta: 1 }),
    );
    expect(pointer.offset).toBe(1);

    const scene = projectSurface(keyboardModel.render());
    const binding = scene.nodes.find((node) =>
      node.bindings.some((candidate) => candidate.commandId === "virtualization.scroll"),
    );
    expect(binding?.bindings[0]).toMatchObject({
      commandId: "virtualization.scroll",
      keyboardRoutes: [{ keys: ["ArrowUp"] }, { keys: ["ArrowDown"] }],
      pointerRoutes: [{ gesture: "scroll", button: null }],
    });
  });

  it("keeps structural rows out of the focus order", () => {
    const model = createVirtualizedList(options(source(100, { key: 0, item: 0 })));
    const rendered = renderElement(model.render(), {
      sessionGeneration: 1n,
      revision: 1n,
      baseRevision: null,
      viewport: model.list.viewport,
    });
    const value = requireRender(rendered);
    const rows = value.scene.nodes.filter((node) => node.semantics?.role === "listitem");
    const viewport = requireScrollViewport(value.scene);
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.filter((node) => node.style.interaction.focusable)).toHaveLength(0);
    expect(viewport.style.interaction.focusable).toBe(true);
    expect(value.interaction.focusOrder).toEqual([BigInt(viewport.id)]);
  });

  it("projects multi-cell row offsets into the scroll-area scene", () => {
    const model = createVirtualizedList({
      ...options(source(100, { key: 0, item: 0 })),
      rowHeight: 2,
    });
    requireValue(model.scrollTo(3));

    const scene = projectSurface(model.render());
    const viewport = scene.nodes.find((node) => node.kind === "ScrollArea");

    expect(viewport?.props).toMatchObject({ kind: "scroll-area", offsetRow: 6 });
    expect(viewport?.semantics?.value).toBe("row 6");
  });

  it.each([32_768, 65_536, 1_000_000])(
    "preserves contract-valid scroll offsets at %i cells",
    (offsetRow) => {
      const scene = projectSurface(
        ScrollArea({
          label: "activity",
          offsetRow,
          children: Text({ text: "activity" }),
        }),
      );
      const viewport = scene.nodes.find((node) => node.kind === "ScrollArea");

      expect(viewport?.props).toMatchObject({ offsetRow });
      expect(viewport?.semantics?.value).toBe(`row ${offsetRow}`);
    },
  );

  it("clamps invalid scroll offsets before scene admission", () => {
    const negative = projectSurface(
      ScrollArea({ offsetRow: -1, children: Text({ text: "activity" }) }),
    );
    const oversized = projectSurface(
      ScrollArea({ offsetRow: Number.MAX_SAFE_INTEGER, children: Text({ text: "activity" }) }),
    );

    expect(negative.nodes.find((node) => node.kind === "ScrollArea")?.props).toMatchObject({
      offsetRow: 0,
    });
    expect(oversized.nodes.find((node) => node.kind === "ScrollArea")?.props).toMatchObject({
      offsetRow: MAX_SCROLL_OFFSET,
    });
  });

  it("keeps disabled scroll surfaces inert", () => {
    const scene = projectSurface(
      ScrollArea({
        label: "activity",
        style: { interaction: { disabled: true } },
        children: Text({ text: "activity" }),
      }),
    );
    const viewport = scene.nodes.find((node) => node.kind === "ScrollArea");

    expect(viewport?.style.interaction).toMatchObject({ disabled: true, focusable: false });
    expect(viewport?.bindings).toEqual(
      expect.arrayContaining([expect.objectContaining({ disabled: true })]),
    );
  });

  it("keeps high cell offsets exact without unbounded spacer nodes", () => {
    const rowHeight = 2;
    const model = createVirtualizedList({
      ...options(source(1_000_000, { key: 0, item: 0 })),
      rowHeight,
    });
    const checkpoints = [
      { itemOffset: 16_384, cellOffset: 32_768, sceneOffset: 32_768 },
      { itemOffset: 32_768, cellOffset: 65_536, sceneOffset: 65_536 },
      { itemOffset: 500_000, cellOffset: 1_000_000, sceneOffset: 1_000_000 },
      { itemOffset: 600_000, cellOffset: 1_200_000, sceneOffset: 4 },
    ];

    for (const checkpoint of checkpoints) {
      const window = requireValue(model.scrollTo(checkpoint.itemOffset));
      expect(window.offset).toBe(checkpoint.itemOffset);
      expect(window.rows[0]?.offset).toBe(window.start * rowHeight);

      const rendered = renderSurface(model.render(), model.list.viewport);
      const viewport = rendered.scene.nodes.find((node) => node.kind === "ScrollArea");
      expect(viewport?.props).toMatchObject({
        kind: "scroll-area",
        offsetRow: checkpoint.sceneOffset,
      });
      expect(viewport?.semantics?.value).toBe(`row ${checkpoint.cellOffset}`);

      const fixedHeights = fixedLayoutHeights(rendered.scene);
      expect(fixedHeights.length).toBeGreaterThan(0);
      expect(Math.max(...fixedHeights)).toBeLessThanOrEqual(32_768);
      expect(rendered.scene.nodes.length).toBeLessThan(128);
      expect(firstVisiblePlacement(rendered, window.visibleStart)?.rect).toMatchObject({
        y: 0,
        height: rowHeight,
      });
      expect(rendered.result.frame.cells).toHaveLength(
        model.list.viewport.columns * model.list.viewport.rows,
      );
    }
  });

  it("keeps high logical offsets bounded for the maximum fixed row height", () => {
    const rowHeight = 1_024;
    const model = createVirtualizedList({
      ...options(source(1_000_000, { key: 0, item: 0 })),
      rowHeight,
    });
    const itemOffset = 600_000;
    const cellOffset = itemOffset * rowHeight;
    const window = requireValue(model.scrollTo(itemOffset));
    expect(window.offset).toBe(itemOffset);
    expect(window.rows[0]?.offset).toBe(window.start * rowHeight);

    const rendered = renderSurface(model.render(), model.list.viewport);
    const viewport = rendered.scene.nodes.find((node) => node.kind === "ScrollArea");
    expect(viewport?.props).toMatchObject({ kind: "scroll-area", offsetRow: 2_048 });
    expect(viewport?.semantics?.value).toBe(`row ${cellOffset}`);

    const fixedHeights = fixedLayoutHeights(rendered.scene);
    expect(Math.max(...fixedHeights)).toBeLessThanOrEqual(32_768);
    expect(rendered.scene.nodes.length).toBeLessThan(128);
    expect(firstVisiblePlacement(rendered, window.visibleStart)?.rect).toMatchObject({
      y: 0,
      height: rowHeight,
    });
    expect(rendered.result.frame.cells).toHaveLength(
      model.list.viewport.columns * model.list.viewport.rows,
    );
  });

  it("keeps high offsets renderable with the maximum logical overscan", () => {
    const model = createVirtualizedList({
      ...options(source(1_000_000, { key: 0, item: 0 })),
      overscan: 1_024,
    });
    requireValue(model.scrollTo(65_536));

    const rendered = renderSurface(model.render(), model.list.viewport);
    const viewport = rendered.scene.nodes.find((node) => node.kind === "ScrollArea");

    expect(viewport?.props).toMatchObject({ offsetRow: 65_536 });
    expectBoundedRender(rendered, 512);
    expect(rendered.scene.nodes.length).toBeLessThan(2_100);
    expect(firstVisiblePlacement(rendered, 65_536)?.rect).toMatchObject({ y: 0, height: 1 });
  });

  it("keeps the million-row boundary projected and bounded", () => {
    const model = createVirtualizedList(options(source(1_000_000, { key: 0, item: 0 })));
    const window = requireValue(model.scrollTo(999_992));
    const rendered = renderSurface(model.render(), model.list.viewport);
    const viewport = rendered.scene.nodes.find((node) => node.kind === "ScrollArea");

    expect(model.controller).toBeUndefined();
    expect(window.offset).toBe(999_992);
    expect(viewport?.props).toMatchObject({ offsetRow: 999_992 });
    expect(viewport?.semantics?.value).toBe("row 999992");
    expectBoundedRender(rendered, 12);
    expect(rendered.scene.nodes.length).toBeLessThan(128);
    expect(firstVisiblePlacement(rendered, window.visibleStart)?.rect).toMatchObject({
      y: 0,
      height: 1,
    });
  });

  it("keeps row-height cell offsets exact when crossing the bounded origin", () => {
    const rowHeight = 2;
    const model = createVirtualizedList({
      ...options(source(1_000_000, { key: 0, item: 0 })),
      rowHeight,
    });

    const atLimit = requireValue(model.scrollTo(500_000));
    const atLimitSurface = renderSurface(model.render(), model.list.viewport);
    const atLimitViewport = atLimitSurface.scene.nodes.find((node) => node.kind === "ScrollArea");
    expect(atLimitViewport?.props).toMatchObject({ offsetRow: 1_000_000 });
    expect(atLimitViewport?.semantics?.value).toBe("row 1000000");
    expect(firstVisiblePlacement(atLimitSurface, atLimit.visibleStart)?.rect).toMatchObject({
      y: 0,
      height: rowHeight,
    });

    const aboveLimit = requireValue(model.scrollTo(500_001));
    const aboveLimitSurface = renderSurface(model.render(), model.list.viewport);
    const aboveLimitViewport = aboveLimitSurface.scene.nodes.find(
      (node) => node.kind === "ScrollArea",
    );
    expect(aboveLimit.rows[0]?.offset).toBe(aboveLimit.start * rowHeight);
    expect(aboveLimitViewport?.props).toMatchObject({ offsetRow: 4 });
    expect(aboveLimitViewport?.semantics?.value).toBe("row 1000002");
    expectBoundedRender(aboveLimitSurface, 12);
    expect(firstVisiblePlacement(aboveLimitSurface, aboveLimit.visibleStart)?.rect).toMatchObject({
      y: 0,
      height: rowHeight,
    });
  });

  it.each([
    { itemOffset: 32_000, rowHeight: 2, sceneOffset: 64_000 },
    { itemOffset: 65_000, rowHeight: 2, sceneOffset: 130_000 },
    { itemOffset: 500_000, rowHeight: 2, sceneOffset: 1_000_000 },
    { itemOffset: 500_000, rowHeight: 3, sceneOffset: 6 },
    { itemOffset: 500_000, rowHeight: 1_024, sceneOffset: 2_048 },
  ])(
    "keeps a million-item source bounded and active at item offset $itemOffset with row height $rowHeight",
    ({ itemOffset, rowHeight, sceneOffset }) => {
      const model = createVirtualizedList({
        ...options(source(1_000_000, { key: 0, item: 0 })),
        rowHeight,
      });
      const window = requireValue(model.scrollTo(itemOffset));
      const rendered = renderSurface(model.render(), model.list.viewport);
      const viewport = requireScrollViewport(rendered.scene);

      expect(window.offset).toBe(itemOffset);
      expect(viewport.props).toMatchObject({ offsetRow: sceneOffset });
      expect(viewport.semantics?.value).toBe(`row ${itemOffset * rowHeight}`);
      expectBoundedRender(rendered, 12);
      expect(rendered.scene.nodes.length).toBeLessThan(128);
      expect(firstVisiblePlacement(rendered, window.visibleStart)?.rect).toMatchObject({
        y: 0,
        height: rowHeight,
      });
    },
  );

  it("renders useful empty and failure states instead of throwing on malformed sources", () => {
    const empty = VirtualizedList({
      ...options({ count: 0, getKey: () => "unused", getItem: () => "unused" }),
      emptyLabel: "nothing matched",
    });
    expect(empty.props).toMatchObject({
      semantics: { role: "status", value: "nothing matched" },
    });

    const malformed = VirtualizedList(
      options({
        count: 1,
        getKey: () => "bad\nkey",
        getItem: () => "bad",
      }),
    );
    expect(malformed.props).toMatchObject({
      semantics: { role: "status", value: "unable to render virtualized list" },
    });

    const invalidCount = VirtualizedList(
      options({
        count: -1,
        getKey: () => "bad",
        getItem: () => "bad",
      }),
    );
    expect(invalidCount.props).toMatchObject({ semantics: { role: "status" } });
  });

  it.each([
    { rows: 513, rowHeight: 1 },
    { rows: 1_026, rowHeight: 2 },
  ])("fails closed before materializing an oversized viewport", ({ rows, rowHeight }) => {
    const calls = { key: 0, item: 0 };
    const surface = VirtualizedList({
      ...options(source(10_000, calls)),
      viewport: { columns: 80, rows },
      rowHeight,
    });

    expect(surface.props).toMatchObject({
      semantics: { role: "status", value: "unable to render virtualized list" },
    });
    expect(calls).toEqual({ key: 0, item: 0 });
  });

  it("does not materialize source records when a row renderer fails", () => {
    const calls = { key: 0, item: 0 };
    const model = createVirtualizedList({
      ...options(source(10_000, calls)),
      renderItem: (): UIElement => {
        throw new Error("row failed");
      },
    });
    const surface = model.render();
    expect(surface.props).toMatchObject({ semantics: { role: "status" } });
    expect(calls.item).toBe(10);
  });
});
