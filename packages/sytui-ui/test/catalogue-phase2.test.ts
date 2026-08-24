import { describe, expect, it } from "vitest";
import { renderElement, type RenderedElement, type UIElement } from "@sytui/jsx";
import {
  Accordion,
  Badge,
  Divider,
  Meter,
  Pagination,
  Spinner,
  Stack,
  Text,
  Tooltip,
} from "../src/index.ts";

const VIEWPORTS = [20, 40, 80, 120] as const;
const ROWS = 20;

describe("SyTUI phase-two catalogue primitives", () => {
  it("exposes status, value, and disclosure semantics", () => {
    expect(Badge({ label: "beta", tone: "accent" }).props).toMatchObject({
      semantics: { role: "status", name: "beta", value: "beta" },
    });
    expect(Divider({ orientation: "vertical", length: 4 }).props).toMatchObject({
      semantics: { role: "separator", value: "vertical" },
      style: {
        layout: { width: { kind: "cells", value: 1 }, height: { kind: "cells", value: 4 } },
      },
    });
    expect(Spinner({ label: "indexing", frame: 2 }).props).toMatchObject({
      semantics: { role: "status", name: "indexing", value: "loading", live: "polite" },
    });
    expect(Meter({ label: "disk", value: 8, max: 10, unit: " GB" }).props).toMatchObject({
      semantics: { role: "progressbar", name: "disk", value: "8 GB" },
    });

    const pagination = Pagination({ page: 3, pageCount: 9, columns: 20 });
    expect(pagination.props).toMatchObject({
      semantics: { role: "toolbar", name: "pagination", value: "page 3 of 9" },
    });
    expect(pagination.children.some((child) => semanticName(child) === "page 3")).toBe(true);
    expect(
      pagination.children.find((child) => semanticName(child) === "page 3")?.props,
    ).toMatchObject({ semantics: { role: "button", state: { selected: true } } });

    const accordion = Accordion({
      id: "sections",
      label: "sections",
      expandedIds: ["details"],
      items: [
        { id: "summary", label: "Summary", content: Text({ text: "overview" }) },
        { id: "details", label: "Details", content: Text({ text: "metadata" }) },
      ],
    });
    const details = accordion.children[1];
    expect(details).toBeDefined();
    expect(details?.children[0]?.props).toMatchObject({
      semantics: {
        role: "button",
        name: "Details",
        state: { expanded: true },
        relationships: ["sections:accordion-header:key-details:accordion-panel:key-details"],
      },
    });
    expect(details?.children[1]?.props).toMatchObject({
      id: "sections:accordion-header:key-details:accordion-panel:key-details",
      semantics: {
        role: "region",
        relationships: ["sections:accordion-header:key-details"],
      },
    });

    const tooltip = Tooltip({
      id: "help",
      label: "help",
      content: "opens documentation",
      open: true,
    });
    expect(tooltip.children[0]?.props).toMatchObject({
      semantics: { role: "button", state: { expanded: true }, relationships: ["help:content"] },
    });
    expect(tooltip.children[1]?.props).toMatchObject({
      id: "help:content",
      semantics: { role: "status", value: "opens documentation", relationships: ["help"] },
    });
  });

  it("clamps hostile numeric and text input without losing useful labels", () => {
    expect(Meter({ value: Number.NEGATIVE_INFINITY, min: 10, max: 20 }).props).toMatchObject({
      semantics: { value: "10" },
    });
    expect(Pagination({ page: 9_999, pageCount: 9_999 }).props).toMatchObject({
      semantics: { value: "page 256 of 256" },
    });
    expect(Spinner({ frames: "", label: "ready", active: false }).props).toMatchObject({
      semantics: { value: "idle" },
    });
  });

  it.each(VIEWPORTS)("keeps every new surface bounded at %i columns", (columns) => {
    const surface = Stack({
      children: [
        Badge({ label: "release candidate", tone: "success" }),
        Divider({ columns }),
        Spinner({ label: "working" }),
        Meter({ label: "capacity", value: 61, columns }),
        Pagination({ page: 7, pageCount: 32, columns }),
        Accordion({
          items: [
            { id: "one", label: "A long section label", content: Text({ text: "one" }) },
            {
              id: "two",
              label: "Another long section label",
              content: Text({ text: "two" }),
              expanded: true,
            },
          ],
        }),
        Tooltip({ label: "hint", content: "a useful hint", open: true }),
      ],
    });
    const rendered = renderAt(surface, columns);
    expect(rendered.cellFrame.columns).toBe(columns);
    expect(rendered.cellFrame.rows).toBe(ROWS);
    expect(rendered.cellFrame.cells).toHaveLength(columns * ROWS);
    for (const placement of rendered.result.layout.placements) {
      const rect = clippedRect(placement.clippedRect);
      expect(rect.x).toBeGreaterThanOrEqual(0);
      expect(rect.y).toBeGreaterThanOrEqual(0);
      expect(rect.x + rect.width).toBeLessThanOrEqual(columns);
      expect(rect.y + rect.height).toBeLessThanOrEqual(ROWS);
    }
    expect(rendered.scene.nodes.some((node) => node.semantics?.role === "toolbar")).toBe(true);
    expect(rendered.scene.nodes.some((node) => node.semantics?.role === "progressbar")).toBe(true);
  });
});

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

function clippedRect(
  value: Readonly<{
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  }> | null,
): Readonly<{
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}> {
  return value ?? { x: 0, y: 0, width: 0, height: 0 };
}

function semanticName(element: UIElement): string | undefined {
  const semantics = element.props.semantics;
  if (!isRecord(semantics)) return undefined;
  const name = semantics.name;
  return typeof name === "string" ? name : undefined;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
