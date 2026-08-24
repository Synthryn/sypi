import {
  DocumentEditorController,
  DocumentSource,
  AgentStreamController,
  SelectionController,
} from "@sytui/controllers";
import {
  renderVirtualList,
  VirtualList,
  type VirtualListDataSource,
  type VirtualListWindow,
} from "@sytui/core";
import { SYTUI_CORE_REVISION, type SceneNode, type SceneSnapshot } from "@sytui/spec";

import type { SoakExecution, SoakMetrics, SoakWorkload } from "./soak-benchmarks-types.ts";

const STREAM_ENTRY_COUNT = 32_768;
const VIRTUAL_ROW_COUNT = 1_000_000;
const POINTER_EVENT_COUNT = 32_768;
const RESIZE_EVENT_COUNT = 256;
const REPEAT_RENDER_COUNT = 128;
const DOCUMENT_LINE_COUNT = 1_000_000;
const DOCUMENT_WINDOW_COUNT = 64;
export const SOAK_WORKLOAD_CARDINALITY = Object.freeze({
  "stream-32k": STREAM_ENTRY_COUNT,
  "virtual-scroll-1m": VIRTUAL_ROW_COUNT,
  "pointer-flood": POINTER_EVENT_COUNT,
  "resize-storm": RESIZE_EVENT_COUNT,
  "repeat-render": REPEAT_RENDER_COUNT,
  "large-document": DOCUMENT_LINE_COUNT,
} satisfies Readonly<Record<SoakWorkload, number>>);

export function runSoakWorkload(workload: SoakWorkload): SoakExecution {
  switch (workload) {
    case "stream-32k":
      return streamWorkload();
    case "virtual-scroll-1m":
      return virtualScrollWorkload();
    case "pointer-flood":
      return pointerWorkload();
    case "resize-storm":
      return resizeWorkload();
    case "repeat-render":
      return repeatedRenderWorkload();
    case "large-document":
      return largeDocumentWorkload();
  }
}

function streamWorkload(): SoakExecution {
  const controller = new AgentStreamController({
    maxBytes: 16 * 1024 * 1024,
    maxEntries: STREAM_ENTRY_COUNT,
  });
  const entries = Array.from({ length: STREAM_ENTRY_COUNT }, (_, index) => ({
    content: `stream-${index}`,
    id: `stream-${index}`,
    kind: "assistant" as const,
    status: "completed" as const,
  }));
  const result = controller.appendMany(entries);
  if (!result.ok) throw new Error(`stream append failed: ${result.error.code}`);
  const snapshot = result.value;
  const first = snapshot.entries[0];
  const last = snapshot.entries.at(-1);
  const metrics = metricsFor({
    bytes: snapshot.bytes,
    events: STREAM_ENTRY_COUNT,
    operations: 1,
    retainedItems: snapshot.entries.length,
    sourceCalls: 0,
  });
  controller.dispose();
  return {
    correctness: {
      bytes: snapshot.bytes,
      firstId: first?.id ?? null,
      lastId: last?.id ?? null,
      retained: snapshot.entries.length,
      trimmed: snapshot.trimmed,
    },
    metrics,
    variant: "agent-stream-append-many-32k",
  };
}

function virtualScrollWorkload(): SoakExecution {
  const calls = { getItem: 0, getKey: 0 };
  const list = createVirtualList(calls, { columns: 120, rows: 40 });
  const offsets = [0, 125_000, 500_000, 750_000, 999_960];
  const windows: Array<Readonly<{ offset: number; rows: number; start: number; end: number }>> = [];
  let maxRows = 0;
  for (const offset of offsets) {
    const window = requireWindow(list.scrollTo(offset));
    windows.push({
      offset: window.offset,
      rows: window.rows.length,
      start: window.start,
      end: window.end,
    });
    maxRows = Math.max(maxRows, window.rows.length);
  }
  const metrics = metricsFor({
    bytes: windows.reduce((total, window) => total + window.rows * 32, 0),
    operations: offsets.length,
    retainedItems: maxRows,
    sourceCalls: calls.getItem + calls.getKey,
  });
  return {
    correctness: {
      calls,
      logicalRows: VIRTUAL_ROW_COUNT,
      windows,
    },
    metrics,
    variant: "core-virtual-list-million-row-scroll",
  };
}

function pointerWorkload(): SoakExecution {
  const items = Array.from({ length: 1_024 }, (_, index) => ({
    id: `pointer-${index}`,
    label: `pointer ${index}`,
  }));
  const controller = new SelectionController({ items, loop: true });
  for (let index = 0; index < POINTER_EVENT_COUNT; index += 1) {
    const result = controller.dispatch({
      gesture: "activate",
      index: index % items.length,
      kind: "pointer",
    });
    if (!result.ok) throw new Error(`pointer dispatch failed: ${result.error.code}`);
  }
  const snapshot = controller.snapshot;
  const metrics = metricsFor({
    bytes: items.reduce((total, item) => total + item.id.length + item.label.length, 0),
    events: POINTER_EVENT_COUNT,
    operations: POINTER_EVENT_COUNT,
    retainedItems: snapshot.items.length,
    sourceCalls: 0,
  });
  controller.dispose();
  return {
    correctness: {
      activeIndex: snapshot.activeIndex,
      events: POINTER_EVENT_COUNT,
      revision: snapshot.revision.toString(),
    },
    metrics,
    variant: "selection-pointer-activation-flood",
  };
}

function resizeWorkload(): SoakExecution {
  const calls = { getItem: 0, getKey: 0 };
  const list = createVirtualList(calls, { columns: 20, rows: 40 });
  const materializedRows: number[] = [];
  for (let index = 0; index < RESIZE_EVENT_COUNT; index += 1) {
    const columns = 20 + (index % 12) * 20;
    const rows = 20 + (index % 5) * 5;
    const window = requireWindow(list.resize({ columns, rows }));
    materializedRows.push(window.rows.length);
  }
  const metrics = metricsFor({
    bytes: materializedRows.reduce((total, rows) => total + rows * 32, 0),
    events: RESIZE_EVENT_COUNT,
    operations: RESIZE_EVENT_COUNT,
    retainedItems: Math.max(...materializedRows),
    sourceCalls: calls.getItem + calls.getKey,
  });
  return {
    correctness: {
      calls,
      events: RESIZE_EVENT_COUNT,
      firstRows: materializedRows[0] ?? 0,
      lastRows: materializedRows.at(-1) ?? 0,
    },
    metrics,
    variant: "core-virtual-list-resize-storm",
  };
}

function repeatedRenderWorkload(): SoakExecution {
  const calls = { getItem: 0, getKey: 0 };
  const list = createVirtualList(calls, { columns: 100, rows: 24 }, 128);
  let lastFrameHash = "";
  let frameCells = 0;
  for (let index = 0; index < REPEAT_RENDER_COUNT; index += 1) {
    const rendered = renderVirtualList(list, (window) => rowsScene(window), {
      metrics: { now: () => index },
      viewport: list.viewport,
    });
    if (!rendered.ok) throw new Error(`repeat render failed: ${rendered.error.code}`);
    lastFrameHash = rendered.value.frame.frameHash;
    frameCells = rendered.value.frame.cells.length;
  }
  return {
    correctness: {
      frameCells,
      frameHash: lastFrameHash,
      renders: REPEAT_RENDER_COUNT,
    },
    metrics: metricsFor({
      bytes: frameCells,
      frames: REPEAT_RENDER_COUNT,
      operations: REPEAT_RENDER_COUNT,
      retainedItems: 128,
      sourceCalls: calls.getItem + calls.getKey,
    }),
    variant: "core-render-virtual-list-repeated-frames",
  };
}

function largeDocumentWorkload(): SoakExecution {
  const lineLength = 64;
  const source = new DocumentSource({
    length: DOCUMENT_LINE_COUNT * lineLength,
    lineCount: DOCUMENT_LINE_COUNT,
    maxWindowLines: 256,
    read: (range) => "x".repeat(range.end - range.start),
    readLines: (range) =>
      Array.from(
        { length: range.end - range.start },
        (_, offset) => `line-${range.start + offset}`,
      ),
  });
  const editor = new DocumentEditorController({ maxWindowLines: 256, source });
  let linesRead = 0;
  let bytesRead = 0;
  for (let index = 0; index < DOCUMENT_WINDOW_COUNT; index += 1) {
    const start = (index * 15_625) % (DOCUMENT_LINE_COUNT - 256);
    const window = editor.readLineWindow(start, 256);
    if (!window.ok) throw new Error(`document window failed: ${window.error.code}`);
    linesRead += window.value.lines.length;
    bytesRead += window.value.lines.reduce((total, line) => total + line.text.length, 0);
  }
  const snapshot = editor.snapshot;
  const metrics = metricsFor({
    bytes: bytesRead,
    operations: DOCUMENT_WINDOW_COUNT,
    retainedItems: snapshot.pieceCount,
    sourceCalls: linesRead,
  });
  editor.dispose();
  return {
    correctness: {
      documentLength: snapshot.length,
      lineCount: snapshot.lineCount ?? null,
      linesRead,
      windows: DOCUMENT_WINDOW_COUNT,
    },
    metrics,
    variant: "document-editor-million-line-virtual-source",
  };
}

function createVirtualList(
  calls: { getItem: number; getKey: number },
  viewport: { readonly columns: number; readonly rows: number },
  count = VIRTUAL_ROW_COUNT,
): VirtualList<string> {
  const source: VirtualListDataSource<string> = {
    count,
    getItem: (index) => {
      calls.getItem += 1;
      return `row-${index}`;
    },
    getKey: (index) => {
      calls.getKey += 1;
      return `row-key-${index}`;
    },
  };
  return new VirtualList({ overscan: 4, source, viewport });
}

function requireWindow<Item>(
  result: ReturnType<VirtualList<Item>["materialize"]>,
): VirtualListWindow<Item> {
  if (!result.ok) throw new Error(`virtual list operation failed: ${result.error.code}`);
  return result.value;
}

function rowsScene(window: VirtualListWindow<string>): SceneSnapshot {
  return sceneForRows(window.rows.length, (index) => window.rows[index]?.item ?? "");
}

function sceneForRows(count: number, text: (index: number) => string): SceneSnapshot {
  const children: string[] = [];
  const nodes: SceneNode[] = [
    {
      bindings: [],
      children,
      id: "1",
      kind: "View",
      portalTarget: null,
      props: { kind: "view", label: "soak" },
      semantics: null,
      style: sceneStyle(false),
    },
  ];
  for (let index = 0; index < count; index += 1) {
    const id = String(index + 2);
    children.push(id);
    nodes.push({
      bindings: [],
      children: [],
      id,
      kind: "Text",
      portalTarget: null,
      props: { kind: "text", selectable: false, text: text(index) },
      semantics: null,
      style: sceneStyle(true),
    });
  }
  return {
    baseRevision: null,
    nodes,
    revision: "1",
    roots: [{ nodeId: "1", surfaceId: "1" }],
    sessionGeneration: "1",
    spec: { contractId: "sytui.core", revision: SYTUI_CORE_REVISION },
    surfaces: [
      {
        columns: 100,
        id: "1",
        kind: "fullscreen",
        ownership: "entire-viewport",
        rows: 24,
      },
    ],
  };
}

function sceneStyle(focusable: boolean): SceneNode["style"] {
  return {
    interaction: { disabled: false, focusable, pointerEvents: "auto" },
    layout: {
      direction: "column",
      gap: 0,
      height: focusable ? { kind: "auto" } : { kind: "fraction", weight: 1 },
      overflow: "clip",
      padding: 0,
      width: { kind: "fraction", weight: 1 },
    },
    paint: { background: "default", emphasis: [], foreground: "default" },
  };
}

function metricsFor(values: Partial<SoakMetrics>): SoakMetrics {
  return Object.freeze({
    bytes: values.bytes ?? 0,
    events: values.events ?? 0,
    frames: values.frames ?? 0,
    heapUsedBytes: 0,
    operations: values.operations ?? 0,
    queuePeak: values.queuePeak ?? 0,
    retainedItems: values.retainedItems ?? 0,
    rssBytes: 0,
    sourceCalls: values.sourceCalls ?? 0,
    ...(values.gcPauseMicros === undefined ? {} : { gcPauseMicros: values.gcPauseMicros }),
  });
}
