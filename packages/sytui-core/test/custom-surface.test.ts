import { describe, expect, it } from "vitest";

import {
  createCustomSurface,
  type CustomSurface,
  type CustomSurfaceSnapshot,
} from "../src/index.ts";

function requireSurface<Slot>(
  result: ReturnType<typeof createCustomSurface<Slot>>,
): CustomSurface<Slot> {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function requireSnapshot(
  result: ReturnType<CustomSurface<string>["render"]>,
): CustomSurfaceSnapshot {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

describe("SyTUI app-local custom surfaces", () => {
  it("renders typed rich runs through a clipped immutable snapshot", () => {
    const surface = requireSurface(
      createCustomSurface<{ readonly label: string }>({
        alt: "custom label",
        protocol: "demo.surface",
        render: (slot, context) => ({
          runs: [
            {
              column: 0,
              hitOwner: "demo.button",
              row: 0,
              semanticOwner: "demo.label",
              style: { attributes: ["bold"], foreground: "cyan" },
              text: `${slot.label}界!`,
            },
            { column: context.viewport.columns - 1, row: 0, text: "x" },
          ],
        }),
      }),
    );

    const snapshot = requireSnapshot(
      surface.render(
        { label: "A" },
        {
          clip: { column: 2, height: 1, row: 0, width: 3 },
          columns: 5,
          origin: { column: 1, row: 0 },
          rows: 1,
        },
      ),
    );

    expect(snapshot.status).toBe("rendered");
    expect(snapshot.clipped).toBe(true);
    expect(snapshot.runs.map((run) => [run.column, run.text, run.width])).toEqual([[2, "界!", 3]]);
    expect(snapshot.runs[0]).toMatchObject({
      hitOwner: "demo.button",
      semanticOwner: "demo.label",
      style: { attributes: ["bold"], foreground: "cyan" },
    });
    expect(snapshot.accessibleText).toBe("界!");
    expect(Object.isFrozen(snapshot)).toBe(true);
    expect(Object.isFrozen(snapshot.runs)).toBe(true);
    expect(Object.isFrozen(snapshot.runs[0])).toBe(true);
  });

  it("wraps rich runs on grapheme boundaries and keeps malformed input observable", () => {
    const surface = requireSurface(
      createCustomSurface({
        alt: "wrapped content",
        protocol: "demo.wrap",
        render: () => ({ runs: [{ column: 0, row: 0, text: "ab\ud800c", wrap: true }] }),
      }),
    );

    const snapshot = requireSnapshot(surface.render("slot", { columns: 2, rows: 3 }));

    expect(snapshot.runs.map((run) => [run.row, run.column, run.text])).toEqual([
      [0, 0, "ab"],
      [1, 0, "�c"],
    ]);
    expect(snapshot.malformedTextClusters).toBe(1);
  });

  it("validates cell width and rejects visible overlap", () => {
    const invalidWidth = requireSurface(
      createCustomSurface({
        alt: "invalid cell",
        protocol: "demo.cell",
        render: () => ({ cells: [{ column: 0, row: 0, text: "界", width: 1 }] }),
      }),
    );
    const widthResult = invalidWidth.render("slot", { columns: 4, rows: 1 });
    expect(widthResult).toMatchObject({
      error: { code: "SYTUI_BOUNDARY_MALFORMED_VALUE" },
      ok: false,
    });

    const overlap = requireSurface(
      createCustomSurface({
        alt: "overlap",
        protocol: "demo.overlap",
        render: () => ({
          cells: [{ column: 0, row: 0, text: "界" }],
          runs: [{ column: 1, row: 0, text: "x" }],
        }),
      }),
    );
    expect(overlap.render("slot", { columns: 4, rows: 1 })).toMatchObject({
      error: { code: "SYTUI_BOUNDARY_MALFORMED_VALUE" },
      ok: false,
    });
  });

  it("fails closed at the configured resource boundary", () => {
    const surface = requireSurface(
      createCustomSurface({
        alt: "bounded",
        limits: { maxOutputSpans: 1, maxRuns: 2 },
        protocol: "demo.limit",
        render: () => ({
          runs: [
            { column: 0, row: 0, text: "a" },
            { column: 0, row: 1, text: "b" },
          ],
        }),
      }),
    );

    expect(surface.render("slot", { columns: 2, rows: 2 })).toMatchObject({
      error: { code: "SYTUI_BOUNDARY_LIMIT_EXCEEDED" },
      ok: false,
    });
  });

  it("returns semantic fallback after deterministic one-shot disposal", () => {
    let disposed = 0;
    const surface = requireSurface(
      createCustomSurface({
        alt: "fallback description",
        onDispose: () => {
          disposed += 1;
        },
        protocol: "demo.lifecycle",
        render: () => ({ runs: [{ column: 0, row: 0, text: "live" }] }),
      }),
    );

    const first = surface.dispose();
    const second = surface.dispose();
    expect(first).toBe(second);
    expect(disposed).toBe(1);
    expect(surface.disposed).toBe(true);

    const fallback = requireSnapshot(surface.render("slot", { columns: 4, rows: 1 }));
    expect(fallback).toMatchObject({
      accessibleText: "fallback description",
      fallbackReason: "disposed",
      runs: [],
      status: "fallback",
    });
  });
});
