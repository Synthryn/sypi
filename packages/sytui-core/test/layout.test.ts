import { describe, expect, it } from "vitest";

import {
  auto,
  fixed,
  flex,
  percent,
  solveLayout,
  type LayoutNode,
  type LayoutPlacement,
  type LayoutResult,
} from "../src/index.ts";

function requireLayout(result: ReturnType<typeof solveLayout>): LayoutResult {
  if (!result.ok) throw new Error(`unexpected layout failure: ${result.error.code}`);
  return result.value;
}

function requireFailure(result: ReturnType<typeof solveLayout>): string {
  if (result.ok) throw new Error("expected layout failure");
  return result.error.code;
}

function placement(result: LayoutResult, id: string): LayoutPlacement {
  const value = result.placements.find((entry) => entry.id === id);
  if (value === undefined) throw new Error(`missing placement: ${id}`);
  return value;
}

function root(children: readonly LayoutNode[], width: number, height: number): LayoutNode {
  return {
    children,
    direction: "row",
    height: fixed(height),
    id: "root",
    width: fixed(width),
  };
}

describe("SyTUI exact layout solver", () => {
  it("conserves integer cells with half-to-even percentage ties", () => {
    const result = requireLayout(
      solveLayout({
        root: root(
          [
            { height: fixed(1), id: "left", width: percent("50") },
            { height: fixed(1), id: "right", width: percent("50") },
          ],
          5,
          1,
        ),
        viewport: { columns: 5, rows: 1 },
      }),
    );

    expect(placement(result, "left").rect).toEqual({ height: 1, width: 2, x: 0, y: 0 });
    expect(placement(result, "right").rect).toEqual({ height: 1, width: 3, x: 2, y: 0 });
    expect(Object.isFrozen(result.placements)).toBe(true);
    expect(Object.isFrozen(placement(result, "left"))).toBe(true);
    expect(Object.isFrozen(placement(result, "left").rect)).toBe(true);
    expect(result.semanticHash).toHaveLength(64);
  });

  it("mirrors source-order tracks without losing the quantized total", () => {
    const result = requireLayout(
      solveLayout({
        root: {
          ...root(
            [
              { height: fixed(1), id: "first", width: percent("50") },
              { height: fixed(1), id: "second", width: percent("50") },
            ],
            5,
            1,
          ),
          reverse: true,
        },
        viewport: { columns: 5, rows: 1 },
      }),
    );

    expect(placement(result, "first").rect).toEqual({ height: 1, width: 3, x: 2, y: 0 });
    expect(placement(result, "second").rect).toEqual({ height: 1, width: 2, x: 0, y: 0 });
    expect(placement(result, "first").rect.x + placement(result, "first").rect.width).toBe(5);
    expect(placement(result, "second").rect.x).toBe(0);
  });

  it("distributes flex space after margins and gaps, with deterministic max freezing", () => {
    const result = requireLayout(
      solveLayout({
        root: {
          ...root(
            [
              {
                height: fixed(1),
                id: "bounded",
                margin: { left: 1, right: 1 },
                maxWidth: 3,
                width: flex("1"),
              },
              {
                height: fixed(1),
                id: "remaining",
                margin: { left: 1, right: 1 },
                width: flex("1"),
              },
            ],
            12,
            1,
          ),
          gap: 1,
        },
        viewport: { columns: 12, rows: 1 },
      }),
    );

    expect(placement(result, "bounded").rect).toEqual({ height: 1, width: 3, x: 1, y: 0 });
    expect(placement(result, "remaining").rect).toEqual({ height: 1, width: 4, x: 7, y: 0 });
  });

  it("shrinks intrinsic flex tracks to the available width while honoring minimums", () => {
    const result = requireLayout(
      solveLayout({
        root: root(
          [
            { id: "first", intrinsic: { height: 1, width: 8 }, minWidth: 4, width: flex("0", "1") },
            {
              id: "second",
              intrinsic: { height: 1, width: 8 },
              minWidth: 4,
              width: flex("0", "1"),
            },
          ],
          10,
          1,
        ),
        viewport: { columns: 10, rows: 1 },
      }),
    );

    expect(placement(result, "first").rect.width).toBe(5);
    expect(placement(result, "second").rect).toMatchObject({ width: 5, x: 5 });
  });

  it("keeps auto intrinsic sizing and centers within padded content", () => {
    const result = requireLayout(
      solveLayout({
        root: {
          ...root([{ id: "auto", intrinsic: { height: 1, width: 2 }, width: auto() }], 8, 3),
          align: "center",
          justify: "center",
          padding: { bottom: 1, left: 1, right: 1, top: 1 },
        },
        viewport: { columns: 8, rows: 3 },
      }),
    );

    expect(placement(result, "auto").rect).toEqual({ height: 1, width: 2, x: 3, y: 1 });
  });

  it("clips overflow at the owning content box and preserves viewport clipping", () => {
    const result = requireLayout(
      solveLayout({
        root: {
          children: [{ height: fixed(1), id: "overflowing", width: fixed(6) }],
          height: fixed(2),
          id: "root",
          overflow: "clip",
          width: fixed(4),
        },
        viewport: { columns: 10, rows: 2 },
      }),
    );

    expect(placement(result, "overflowing").rect).toEqual({ height: 1, width: 6, x: 0, y: 0 });
    expect(placement(result, "overflowing").clippedRect).toEqual({
      height: 1,
      width: 4,
      x: 0,
      y: 0,
    });
  });

  it("scrolls children by integer cells and clips negative origins", () => {
    const result = requireLayout(
      solveLayout({
        root: {
          children: [{ height: fixed(1), id: "scrolled", width: fixed(6) }],
          height: fixed(2),
          id: "root",
          overflow: "clip",
          scroll: { columns: 2 },
          width: fixed(4),
        },
        viewport: { columns: 10, rows: 2 },
      }),
    );

    expect(placement(result, "scrolled").rect).toEqual({ height: 1, width: 6, x: -2, y: 0 });
    expect(placement(result, "scrolled").clippedRect).toEqual({
      height: 1,
      width: 4,
      x: 0,
      y: 0,
    });
  });

  it("admits named responsive conditions and explicit owner-clipped overlays", () => {
    const result = requireLayout(
      solveLayout({
        conditions: [
          { maxColumns: 5, name: "compact" },
          { minColumns: 6, name: "wide" },
        ],
        overlays: [
          {
            clipToOwner: true,
            height: 2,
            id: "dialog",
            ownerId: "root",
            width: 4,
            x: -2,
            y: 1,
            zIndex: 3,
          },
        ],
        root: root([], 5, 3),
        viewport: { columns: 5, rows: 3 },
      }),
    );

    expect(result.activeConditions).toEqual(["compact"]);
    expect(placement(result, "dialog")).toMatchObject({
      clippedRect: { height: 2, width: 2, x: 0, y: 1 },
      isOverlay: true,
      zIndex: 3,
    });
  });

  it("handles the zero-cell and one-cell boundaries without negative sizes", () => {
    const zeroResult = requireLayout(
      solveLayout({ root: { id: "zero" }, viewport: { columns: 0, rows: 0 } }),
    );
    const oneResult = requireLayout(
      solveLayout({ root: { id: "one" }, viewport: { columns: 1, rows: 1 } }),
    );

    expect(placement(zeroResult, "zero")).toMatchObject({
      clippedRect: null,
      rect: { height: 0, width: 0, x: 0, y: 0 },
      visible: false,
    });
    expect(placement(oneResult, "one")).toMatchObject({
      clippedRect: { height: 1, width: 1, x: 0, y: 0 },
      visible: true,
    });
  });

  it("rejects duplicate IDs, malformed decimals, and inverted constraints", () => {
    const duplicateCode = requireFailure(
      solveLayout({
        root: root([{ id: "same" }, { id: "same" }], 4, 1),
        viewport: { columns: 4, rows: 1 },
      }),
    );
    const decimalCode = requireFailure(
      solveLayout({
        root: { id: "bad", width: percent("1e2") },
        viewport: { columns: 4, rows: 1 },
      }),
    );
    const constraintCode = requireFailure(
      solveLayout({
        root: { id: "bad-bounds", maxWidth: 1, minWidth: 2 },
        viewport: { columns: 4, rows: 1 },
      }),
    );
    const overlayCode = requireFailure(
      solveLayout({
        overlays: [
          {
            height: 1,
            id: "too-wide",
            ownerId: "root",
            width: 2 ** 31,
            x: 0,
            y: 0,
            zIndex: 0,
          },
        ],
        root: { id: "root" },
        viewport: { columns: 4, rows: 1 },
      }),
    );

    expect(duplicateCode).toBe("SYTUI_BOUNDARY_MALFORMED_VALUE");
    expect(decimalCode).toBe("SYTUI_BOUNDARY_MALFORMED_VALUE");
    expect(constraintCode).toBe("SYTUI_BOUNDARY_MALFORMED_VALUE");
    expect(overlayCode).toBe("SYTUI_BOUNDARY_UNSAFE_NUMBER");
  });
});
