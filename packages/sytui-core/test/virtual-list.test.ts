import { describe, expect, it } from "vitest";

import {
  SYTUI_CORE_REVISION,
  type DeclaredStyle,
  type SceneNode,
  type SceneSnapshot,
} from "@sytui/spec";

import {
  MAX_VIRTUAL_LIST_MATERIALIZED_ROWS,
  VirtualList,
  renderVirtualList,
  type VirtualListDataSource,
  type VirtualListWindow,
} from "../src/virtual-list.ts";
import type { SceneRenderResult } from "../src/render-pipeline.ts";

function requireValue<Value>(
  result:
    | { readonly ok: true; readonly value: Value }
    | { readonly ok: false; readonly error: unknown },
): Value {
  if (!result.ok) throw new Error("unexpected virtual-list failure");
  return result.value;
}

function source(count: number, label = "row"): VirtualListDataSource<string> {
  return {
    count,
    getKey: (index) => `${label}-${index}`,
    getItem: (index) => `${label}-${index}`,
  };
}

function findRow<Item>(
  window: VirtualListWindow<Item>,
  key: string,
): VirtualListWindow<Item>["rows"][number] {
  const row = window.rows.find((candidate) => candidate.key === key);
  if (row === undefined) throw new Error(`missing row ${key}`);
  return row;
}

function requireRender(result: ReturnType<typeof renderVirtualList<string>>): SceneRenderResult {
  if (!result.ok)
    throw new Error(
      `unexpected render failure: ${result.error.code} ${JSON.stringify(result.error)}`,
    );
  return result.value;
}

describe("SyTUI framework-owned virtual list", () => {
  it("materializes only a bounded keyed window from 10,000 logical rows", () => {
    let keyCalls = 0;
    let itemCalls = 0;
    const list = new VirtualList<string>({
      source: {
        count: 10_000,
        getKey: (index) => {
          keyCalls += 1;
          return `row-${index}`;
        },
        getItem: (index) => {
          itemCalls += 1;
          return `row-${index}`;
        },
      },
      viewport: { columns: 20, rows: 8 },
      overscan: 2,
    });

    const first = requireValue(list.materialize());
    expect(first.totalCount).toBe(10_000);
    expect(first.totalRows).toBe(10_000);
    expect(first.visibleStart).toBe(0);
    expect(first.visibleEnd).toBe(8);
    expect(first.start).toBe(0);
    expect(first.end).toBe(10);
    expect(first.rows).toHaveLength(10);
    expect(first.rows.at(-1)?.key).toBe("row-9");
    expect(keyCalls).toBe(10);
    expect(itemCalls).toBe(10);
    expect(requireValue(list.materialize())).toBe(first);
    expect(keyCalls).toBe(10);
    expect(itemCalls).toBe(10);

    const scrolled = requireValue(list.scrollTo(5_000));
    expect(scrolled.visibleStart).toBe(5_000);
    expect(scrolled.visibleEnd).toBe(5_008);
    expect(scrolled.start).toBe(4_998);
    expect(scrolled.end).toBe(5_010);
    expect(scrolled.rows).toHaveLength(12);
    expect(scrolled.rows.map((row) => row.index)).toEqual(
      Array.from({ length: 12 }, (_, index) => 4_998 + index),
    );
    expect(scrolled.totalCount).toBe(10_000);
    expect(keyCalls).toBe(22);
    expect(itemCalls).toBe(22);
  });

  it("reuses stable keyed rows across overlapping scroll windows", () => {
    const list = new VirtualList<string>({
      source: source(10_000),
      viewport: { columns: 40, rows: 6 },
      overscan: 2,
    });
    const first = requireValue(list.materialize());
    const firstOverlap = findRow(first, "row-5");

    const scrolled = requireValue(list.scrollTo(3));
    const secondOverlap = findRow(scrolled, "row-5");
    expect(secondOverlap).toBe(firstOverlap);
    expect(scrolled.invalidationReason).toBe("scroll");
    expect(scrolled.invalidationEpoch).toBe(first.invalidationEpoch + 1n);
    expect(scrolled.revision).toBe(first.revision + 1n);
  });

  it("reuses cached source results while scrolling through adjacent windows", () => {
    const calls = { getItem: 0, getKey: 0 };
    const list = new VirtualList<string>({
      source: {
        count: 100,
        getKey: (index) => {
          calls.getKey += 1;
          return `row-${index}`;
        },
        getItem: (index) => {
          calls.getItem += 1;
          return `item-${index}`;
        },
      },
      viewport: { columns: 40, rows: 4 },
      overscan: 1,
    });

    requireValue(list.materialize());
    expect(calls).toEqual({ getItem: 5, getKey: 5 });

    const firstScroll = requireValue(list.scrollTo(1));
    expect(firstScroll.rows.map((row) => row.index)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(calls).toEqual({ getItem: 6, getKey: 6 });

    const secondScroll = requireValue(list.scrollTo(2));
    expect(secondScroll.rows.map((row) => row.index)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(calls).toEqual({ getItem: 7, getKey: 7 });

    requireValue(list.invalidate());
    expect(calls).toEqual({ getItem: 13, getKey: 13 });
  });

  it("keeps rapid scroll materialization bounded for a million-row source", () => {
    const calls = { getItem: 0, getKey: 0 };
    const list = new VirtualList<string>({
      source: {
        count: 1_000_000,
        getKey: (index) => {
          calls.getKey += 1;
          return `row-${index}`;
        },
        getItem: (index) => {
          calls.getItem += 1;
          return `item-${index}`;
        },
      },
      viewport: { columns: 80, rows: 20 },
      overscan: 2,
    });

    const first = requireValue(list.materialize());
    expect(first.rows).toHaveLength(22);
    for (let offset = 1; offset <= 1_024; offset += 1) {
      const window = requireValue(list.scrollTo(offset));
      expect(window.rows.length).toBeLessThanOrEqual(24);
      expect(window.rows[0]?.index).toBe(Math.max(0, offset - 2));
    }

    expect(calls).toEqual({ getItem: 1_046, getKey: 1_046 });
  });

  it("invalidates rows and clamps the anchor when data or viewport changes", () => {
    const list = new VirtualList<string>({
      source: source(100),
      viewport: { columns: 20, rows: 10 },
      overscan: 1,
    });
    const initial = requireValue(list.scrollTo(90));
    expect(initial.offset).toBe(90);
    const updated = requireValue(
      list.update({
        count: 12,
        getKey: (index) => `updated-${index}`,
        getItem: (index) => `updated-value-${index}`,
      }),
    );
    expect(updated.offset).toBe(2);
    expect(updated.rows.find((row) => row.index === 2)?.item).toBe("updated-value-2");
    expect(updated.invalidationReason).toBe("data");
    expect(updated.revision).toBe(initial.revision + 1n);

    const resized = requireValue(list.resize({ columns: 80, rows: 4 }));
    expect(resized.viewport).toEqual({ columns: 80, rows: 4 });
    expect(resized.invalidationReason).toBe("resize");
    expect(resized.revision).toBe(updated.revision + 1n);

    const explicit = requireValue(list.invalidate());
    expect(explicit.invalidationReason).toBe("explicit");
    expect(explicit.revision).toBe(resized.revision + 1n);
  });

  it("renders each width through the canonical scene and CellFrame pipeline", () => {
    const list = new VirtualList<string>({
      source: source(10_000),
      viewport: { columns: 20, rows: 8 },
      overscan: 2,
    });

    for (const columns of [20, 40, 80]) {
      const window = requireValue(list.resize({ columns, rows: 8 }));
      const rendered = renderVirtualList(list, sceneForWindow, {
        viewport: { columns, rows: 8 },
      });
      const frame = requireRender(rendered).frame;
      expect(frame.columns).toBe(columns);
      expect(frame.rows).toBe(8);
      expect(frame.spans.map((span) => span.text).join("")).toContain("row-0");
      expect(window.rows.length).toBeLessThanOrEqual(12);
    }
  });

  it("fails closed for invalid navigation and malformed materialized keys", () => {
    const list = new VirtualList<string>({
      source: source(10),
      viewport: { columns: 20, rows: 4 },
    });
    expect(list.scrollTo(-1)).toMatchObject({ ok: false });

    const malformed = new VirtualList<string>({
      source: {
        count: 1,
        getKey: () => "bad\nkey",
        getItem: () => "value",
      },
      viewport: { columns: 20, rows: 4 },
    });
    expect(malformed.materialize()).toMatchObject({ ok: false });
    expect(
      () =>
        new VirtualList<string>({
          source: source(10),
          viewport: { columns: 20, rows: 32_768 },
          overscan: MAX_VIRTUAL_LIST_MATERIALIZED_ROWS,
        }),
    ).toThrow("overscan must be between 0 and 1024 logical rows");
  });
});

const layout: DeclaredStyle["layout"] = {
  direction: "column",
  gap: 0,
  height: { kind: "fraction", weight: 1 },
  overflow: "clip",
  padding: 0,
  width: { kind: "fraction", weight: 1 },
};

const paint: DeclaredStyle["paint"] = {
  background: "default",
  emphasis: [],
  foreground: "default",
};

const interaction: DeclaredStyle["interaction"] = {
  disabled: false,
  focusable: false,
  pointerEvents: "auto",
};

function sceneForWindow(window: VirtualListWindow<string>): SceneSnapshot {
  const rowNodes: SceneNode[] = window.rows.map((row) => ({
    bindings: [],
    children: [],
    id: String(row.index + 2),
    kind: "Text",
    portalTarget: null,
    props: { kind: "text", selectable: true, text: row.item },
    semantics: null,
    style: {
      interaction,
      layout: { ...layout, height: { kind: "cells", value: row.height } },
      paint,
    },
  }));
  const root: SceneNode = {
    bindings: [],
    children: rowNodes.map((row) => row.id),
    id: "1",
    kind: "View",
    portalTarget: null,
    props: { kind: "view", label: "virtual list" },
    semantics: null,
    style: { interaction, layout, paint },
  };
  return {
    baseRevision: null,
    nodes: [root, ...rowNodes],
    roots: [{ nodeId: root.id, surfaceId: "1" }],
    sessionGeneration: "1",
    spec: { contractId: "sytui.core", revision: SYTUI_CORE_REVISION },
    surfaces: [
      {
        columns: window.viewport.columns,
        id: "1",
        kind: "fullscreen",
        ownership: "entire-viewport",
        rows: window.viewport.rows,
      },
    ],
    revision: window.revision.toString(),
  };
}
