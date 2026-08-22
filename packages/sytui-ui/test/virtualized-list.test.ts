import { describe, expect, it } from "vitest";

import {
  createVirtualizedList,
  VirtualizedList,
  type VirtualizedListOptions,
} from "../src/virtualized-list.ts";
import { Text } from "../src/controls.ts";
import { VirtualizationController } from "@sytui/controllers";
import { projectElement, type UIElement } from "@sytui/jsx";
import type { VirtualListDataSource, VirtualListResult } from "@sytui/core";
import type { SceneSnapshot } from "@sytui/spec";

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

function options(
  dataSource: VirtualListDataSource<string>,
  renderCount?: { value: number },
): VirtualizedListOptions<string> {
  return {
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

  it("scrolls valid sources beyond the controller item bound", () => {
    const model = createVirtualizedList(options(source(65_537, { key: 0, item: 0 })));

    const scrolled = requireValue(model.scrollTo(1_000));

    expect(model.controller).toBeUndefined();
    expect(scrolled.offset).toBe(1_000);
    expect(scrolled.visibleStart).toBe(1_000);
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

  it("projects multi-cell row offsets into the scroll-area scene", () => {
    const model = createVirtualizedList({
      ...options(source(100, { key: 0, item: 0 })),
      rowHeight: 2,
    });
    requireValue(model.scrollTo(3));

    const scene = projectSurface(model.render());
    const viewport = scene.nodes.find((node) => node.kind === "ScrollArea");

    expect(viewport?.props).toMatchObject({ kind: "scroll-area", offsetRow: 6 });
  });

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
