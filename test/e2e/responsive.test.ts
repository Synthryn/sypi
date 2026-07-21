/**
 * test/e2e/responsive — core/tui responsive layout proven against a real render.
 *
 * `hstack(collapseBelow)` is the T-335 responsive primitive: above the breakpoint
 * its columns sit side by side, below it they stack vertically at full width.
 * These tests mount an `hstack` component through the VT harness and read the
 * emulated grid at 20/40/60 columns — so the breakpoint is verified against what
 * the terminal actually paints, not the builder's return value. A resize
 * mid-mount confirms the same component reflows live when `onResize` fires.
 */
import { describe, expect, it } from "vitest";
import type { Component } from "@earendil-works/pi-tui";
import { hstack, type LineBuilder, tuiComponent } from "../../core/index.ts";
import { mountBoard } from "./board-harness.ts";

const leftColumn: LineBuilder = () => ["LEFT"];
const rightColumn: LineBuilder = () => ["RIGHT"];

/** Two labelled columns that share the width, collapsing to a stack below 40. */
function twoColumnBoard(): Component {
  const build = hstack(
    [
      { child: leftColumn, size: "grow" },
      { child: rightColumn, size: "grow" },
    ],
    { gap: 1, collapseBelow: 40 },
  );
  return tuiComponent({ build });
}

const bothOnOneLine = (viewport: string[]): boolean =>
  viewport.some((line) => line.includes("LEFT") && line.includes("RIGHT"));

const stacked = (viewport: string[]): boolean =>
  !bothOnOneLine(viewport) &&
  viewport.some((line) => line.trim() === "LEFT") &&
  viewport.some((line) => line.trim() === "RIGHT");

describe("core/tui hstack(collapseBelow: 40)", () => {
  it("keeps columns side-by-side at 40 and 60 columns", async () => {
    for (const cols of [40, 60]) {
      const board = await mountBoard<void>(() => twoColumnBoard(), { cols, rows: 6 });
      expect(bothOnOneLine(board.viewport())).toBe(true);
      board.dispose();
    }
  });

  it("collapses the columns to a vertical stack at 20 columns", async () => {
    const board = await mountBoard<void>(() => twoColumnBoard(), { cols: 20, rows: 6 });
    expect(stacked(board.viewport())).toBe(true);
    board.dispose();
  });

  it("reflows live when the terminal is resized mid-mount", async () => {
    const board = await mountBoard<void>(() => twoColumnBoard(), { cols: 60, rows: 6 });
    expect(bothOnOneLine(board.viewport())).toBe(true);
    await board.resize(20, 6);
    expect(stacked(board.viewport())).toBe(true);
    board.dispose();
  });
});
