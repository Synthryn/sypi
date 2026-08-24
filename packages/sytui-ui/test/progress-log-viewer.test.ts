import { describe, expect, it } from "vitest";

import { renderElement, type RenderedElement, type UIElement } from "@sytui/jsx";
import {
  LogViewer,
  LOG_VIEWER_TRUNCATION_MARKER,
  MAX_LOG_VIEWER_MATERIALIZED,
  Progress,
  type LogViewerEntry,
} from "../src/index.ts";
import { semanticRole } from "./helpers.ts";

const VIEWPORTS = [20, 40, 80, 120] as const;
const ROWS = 12;

function renderAt(element: UIElement, columns: number): RenderedElement {
  const rendered = renderElement(element, {
    sessionGeneration: 1n,
    revision: 1n,
    baseRevision: null,
    viewport: { columns, rows: ROWS },
  });
  if (!rendered.ok) throw new Error(rendered.error.code);
  return rendered.value;
}

function textOf(element: UIElement): string {
  const value = element.props.text;
  return (typeof value === "string" ? value : "") + element.children.map(textOf).join("");
}

function expectBounded(rendered: RenderedElement, columns: number): void {
  expect(rendered.cellFrame).toMatchObject({ columns, rows: ROWS });
  expect(rendered.cellFrame.cells).toHaveLength(columns * ROWS);
  for (const placement of rendered.result.layout.placements) {
    const clipped = placement.clippedRect ?? { x: 0, y: 0, width: 0, height: 0 };
    expect(placement.visible).toBe(placement.clippedRect !== null);
    expect(clipped.x).toBeGreaterThanOrEqual(0);
    expect(clipped.y).toBeGreaterThanOrEqual(0);
    expect(clipped.x + clipped.width).toBeLessThanOrEqual(columns);
    expect(clipped.y + clipped.height).toBeLessThanOrEqual(ROWS);
  }
}

describe("SyTUI progress and log content surfaces", () => {
  it("clamps progress values and exposes a bounded progressbar semantic", () => {
    const surface = Progress({ value: 150, max: 100, label: "compile" });

    expect(surface.props).toMatchObject({
      label: "compile",
      semantics: { role: "progressbar", name: "compile", value: "100%" },
    });
    expect(textOf(surface)).toContain("#");
    expect(textOf(surface)).toContain("100%");
  });

  it.each(VIEWPORTS)("keeps progress bounded at %i columns", (columns) => {
    const rendered = renderAt(Progress({ value: 42, label: "build", columns }), columns);
    expectBounded(rendered, columns);
    expect(rendered.scene.nodes.some((node) => node.semantics?.role === "progressbar")).toBe(true);
  });

  it("materializes a bounded tail of log lines and preserves list semantics", () => {
    const entries: LogViewerEntry[] = Array.from(
      { length: MAX_LOG_VIEWER_MATERIALIZED + 20 },
      (_, index) => ({
        id: index,
        message: `line ${String(index)}`,
        level: levelFor(index),
        timestamp: "12:00",
      }),
    );
    const surface = LogViewer({ entries, maxMaterialized: 7, columns: 80 });

    expect(surface.children).toHaveLength(7);
    expect(surface.children.every((child) => semanticRole(child) === "listitem")).toBe(true);
    expect(surface.props).toMatchObject({
      semantics: { role: "log", value: `${String(entries.length)} entries`, live: "polite" },
    });
    expect(textOf(surface)).toContain(`line ${String(entries.length - 7)}`);
  });

  it("keeps log row keys stable across repeated content revisions", () => {
    const first = LogViewer({
      entries: [{ id: "tail", message: "waiting", level: "info" }],
      maxMaterialized: 4,
    });
    const second = LogViewer({
      entries: [{ id: "tail", message: "ready", level: "info" }],
      maxMaterialized: 4,
    });

    expect(first.children[0]?.key).toMatch(/^sytui:log-entry:tail:0:/u);
    expect(second.children[0]?.key).toBe(first.children[0]?.key);
    expect(textOf(second)).toContain("ready");
  });

  it("shows a receipt when the logical log exceeds its retained bound", () => {
    const entries = Array.from({ length: 8_193 }, (_, index) => ({
      id: index,
      message: `line ${String(index)}`,
    }));
    const surface = LogViewer({ entries, maxMaterialized: 3 });

    expect(textOf(surface)).toContain(LOG_VIEWER_TRUNCATION_MARKER);
    expect(surface.children).toHaveLength(3);
    expect(surface.props).toMatchObject({
      semantics: {
        role: "log",
        description: "following tail; older entries omitted",
      },
    });
  });

  it.each(VIEWPORTS)("keeps log metadata and semantics bounded at %i columns", (columns) => {
    const rendered = renderAt(
      LogViewer({
        entries: [{ id: "entry", message: "assistant: café 😀", level: "warn", timestamp: "now" }],
        columns,
      }),
      columns,
    );
    expectBounded(rendered, columns);
    expect(rendered.scene.nodes.some((node) => node.semantics?.role === "log")).toBe(true);
    expect(rendered.scene.nodes.some((node) => node.semantics?.role === "listitem")).toBe(true);
  });

  it("renders explicit lifecycle states instead of a blank log", () => {
    expect(LogViewer({ entries: [] }).children[0]?.props.semantics).toMatchObject({
      role: "status",
      value: "no log entries",
    });
    expect(LogViewer({ status: "loading" }).children[0]?.props.semantics).toMatchObject({
      role: "status",
      live: "polite",
      value: "loading log...",
    });
    expect(
      LogViewer({ status: "error", errorLabel: "retry log" }).children[0]?.props.semantics,
    ).toMatchObject({
      role: "status",
      live: "assertive",
      value: "retry log",
    });
  });

  it("keeps log scrolling reachable through keyboard and wheel routes", () => {
    const surface = LogViewer({
      label: "events",
      entries: [{ id: "entry", message: "ready" }],
      bindings: [{ commandId: "events.refresh", keyboardRoutes: [{ keys: ["r"] }] }],
    });

    expect(surface.props).toMatchObject({
      style: { interaction: { disabled: false, focusable: true } },
      semantics: { role: "log", name: "events" },
    });
    expect(surface.props.bindings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ commandId: "events.refresh" }),
        expect.objectContaining({
          commandId: "log.previous",
          keyboardRoutes: [{ keys: ["ArrowUp"] }, { keys: ["k"] }],
        }),
        expect.objectContaining({
          commandId: "log.scroll",
          pointerRoutes: [{ gesture: "scroll", button: null }],
        }),
      ]),
    );
  });

  it("disables log navigation while loading without dropping the key legend", () => {
    const surface = LogViewer({
      label: "events",
      entries: [{ id: "entry", message: "waiting" }],
      status: "loading",
    });

    expect(surface.props).toMatchObject({
      style: { interaction: { disabled: true, focusable: false } },
      semantics: { role: "log", state: { disabled: true } },
    });
    expect(surface.props.bindings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ commandId: "log.previous", disabled: true }),
        expect.objectContaining({ commandId: "log.scroll", disabled: true }),
      ]),
    );
  });

  it("filters before materializing the bounded tail", () => {
    const entries: LogViewerEntry[] = Array.from({ length: 8_192 }, (_, index) => ({
      id: index,
      message: logMessageFor(index),
    }));
    const surface = LogViewer({ entries, search: "WORKER", maxMaterialized: 3 });

    expect(surface.children).toHaveLength(3);
    expect(textOf(surface)).toContain("worker 8190");
    expect(textOf(surface)).not.toContain("request");
    expect(surface.props).toMatchObject({
      semantics: {
        role: "log",
        value: "4096 matching entries of 8192",
        description: "searching for WORKER; following tail",
      },
    });
  });

  it("reports bounded search input and supports explicit case sensitivity", () => {
    const query = "A".repeat(600);
    const insensitive = LogViewer({
      lines: ["Alpha", "beta"],
      search: "alpha",
      maxMaterialized: 2,
    });
    const sensitive = LogViewer({
      lines: ["Alpha", "alpha"],
      query: "alpha",
      caseSensitive: true,
      maxMaterialized: 2,
    });
    const bounded = LogViewer({ lines: ["alpha"], search: query });

    expect(textOf(insensitive)).toContain("Alpha");
    expect(textOf(sensitive)).toContain("alpha");
    expect(textOf(sensitive)).not.toContain("Alpha");
    expect(descriptionOf(bounded)).toContain("log: search query truncated");
  });

  it("shows a receipt when one record exceeds the retained line window", () => {
    const surface = LogViewer({
      entries: [{ id: "burst", message: "x\n".repeat(8_192) }],
      maxMaterialized: 3,
    });

    expect(textOf(surface)).toContain(LOG_VIEWER_TRUNCATION_MARKER);
    expect(descriptionOf(surface)).toContain("older entries omitted");
  });
});

function levelFor(index: number): LogViewerEntry["level"] {
  return index % 2 === 0 ? "info" : "debug";
}

function logMessageFor(index: number): string {
  return index % 2 === 0 ? `worker ${String(index)}` : `request ${String(index)}`;
}

function descriptionOf(element: UIElement): string | undefined {
  const semantics: unknown = element.props.semantics;
  if (semantics === null || typeof semantics !== "object" || Array.isArray(semantics)) {
    return undefined;
  }
  const description: unknown = (semantics as { readonly description?: unknown }).description;
  return typeof description === "string" ? description : undefined;
}
