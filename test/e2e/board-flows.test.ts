/**
 * test/e2e/board-flows — real jardopi boards driven through the VT harness.
 *
 * Proves the rig against shipping code: the core picker (`pickValue`) mounted via
 * `ctx.ui.custom` (arrow/enter/escape), and the jardopi-tasks Kanban
 * (`createTaskKanban`). Every assertion reads `viewport()` — the emulated screen
 * grid after a real differential render — not the component's own `render()`.
 *
 * ── SGR-1006 mouse: jardopi decodes it at the board seam (T-341) ──
 * The Pi host never decodes SGR mouse reports (its stdin-buffer only splits a
 * batched read into whole sequences; `parseKey` has no mouse branch). So a
 * full-height jardopi board parses the raw `ESC[<b;x;yM` bytes itself: core's
 * `installBoardMouse` turns tracking on, and the board threads mouse bytes
 * through its own `handleInput` (the path this harness exercises — `tui.js`
 * forwards raw bytes to `focusedComponent.handleInput`, and there is no
 * `onTerminalInput` off a fake ctx). The full-height `pickValue` below is the
 * proof consumer: wheel scrolls, click selects.
 */
import { describe, expect, it } from "vitest";
import type { SelectItem, SelectListTheme } from "@earendil-works/pi-tui";
import { pickValue } from "../../core/index.ts";
import { createTaskKanban, PLAIN_STYLE } from "../../extensions/jardopi-tasks/board.ts";
import type { TaskDoc } from "../../extensions/jardopi-tasks/frontmatter.ts";
import type { BoardData } from "../../extensions/jardopi-tasks/store.ts";
import { mountBoard, mountViaCustom } from "./board-harness.ts";

/** Identity list theme — renders the picker without a live, terminal-bound theme. */
const IDENTITY_LIST_THEME: SelectListTheme = {
  selectedPrefix: (text) => text,
  selectedText: (text) => text,
  description: (text) => text,
  scrollInfo: (text) => text,
  noMatch: (text) => text,
};

function task(id: string, title: string, priority: string | null): TaskDoc {
  return {
    meta: {
      id,
      title,
      status: "todo",
      assignee: null,
      priority,
      tags: [],
      depends_on: [],
      created_at: "2026-01-01",
      updated_at: "2026-01-01",
    },
    body: "",
  };
}

describe("core picker (pickValue) — Convention-A anchored SelectList", () => {
  const items: SelectItem[] = [
    { value: "alpha", label: "Alpha" },
    { value: "bravo", label: "Bravo" },
    { value: "charlie", label: "Charlie" },
  ];

  it("renders every option and marks the first as selected (40 cols)", async () => {
    const { board } = await mountViaCustom<string | undefined>(
      (ctx) => pickValue(ctx, items, IDENTITY_LIST_THEME),
      { cols: 40, rows: 10 },
    );
    const screen = board.screen();
    expect(screen).toContain("Alpha");
    expect(screen).toContain("Bravo");
    expect(screen).toContain("Charlie");
    // The selected row carries the "→ " marker; the others carry two spaces.
    expect(board.viewport().some((line) => line.startsWith("→ Alpha"))).toBe(true);
    expect(board.viewport().some((line) => line.startsWith("→ Bravo"))).toBe(false);
    board.dispose();
  });

  it("arrows move the selection and enter resolves the chosen value", async () => {
    const { board, result } = await mountViaCustom<string | undefined>(
      (ctx) => pickValue(ctx, items, IDENTITY_LIST_THEME),
      { cols: 40, rows: 10 },
    );
    await board.press("down");
    await board.press("down");
    expect(board.viewport().some((line) => line.startsWith("→ Charlie"))).toBe(true);
    expect(board.viewport().some((line) => line.startsWith("→ Alpha"))).toBe(false);
    await board.press("enter");
    await expect(result).resolves.toBe("charlie");
    board.dispose();
  });

  it("escape cancels the picker and resolves undefined", async () => {
    const { board, result } = await mountViaCustom<string | undefined>(
      (ctx) => pickValue(ctx, items, IDENTITY_LIST_THEME),
      { cols: 40, rows: 8 },
    );
    await board.press("escape");
    await expect(result).resolves.toBeUndefined();
    board.dispose();
  });

  it("full-height: a wheel-down SGR report moves the selection", async () => {
    const { board } = await mountViaCustom<string | undefined>(
      (ctx) => pickValue(ctx, items, IDENTITY_LIST_THEME, "full"),
      { cols: 40, rows: 12 },
    );
    // Wheel down (button 65 = 64|1); position is irrelevant for a wheel notch.
    await board.send("\x1b[<65;1;1M");
    expect(board.viewport().some((line) => line.startsWith("→ Bravo"))).toBe(true);
    expect(board.viewport().some((line) => line.startsWith("→ Alpha"))).toBe(false);
    board.dispose();
  });

  it("full-height: a left-click SGR report selects the clicked row", async () => {
    const { board, result } = await mountViaCustom<string | undefined>(
      (ctx) => pickValue(ctx, items, IDENTITY_LIST_THEME, "full"),
      { cols: 40, rows: 12 },
    );
    // Left press (button 0) at wire row 3 → 0-based row 2 → "charlie".
    await board.send("\x1b[<0;1;3M");
    await expect(result).resolves.toBe("charlie");
    board.dispose();
  });
});

describe("jardopi-tasks Kanban (createTaskKanban)", () => {
  it("renders status columns, cards and the hint (40 cols); any key dismisses", async () => {
    const data: BoardData = {
      statuses: ["todo", "doing", "done"],
      columns: new Map<string, TaskDoc[]>([
        ["todo", [task("T-1", "First task", "high")]],
        ["doing", [task("T-2", "Second task", null)]],
        ["done", []],
      ]),
      blocked: [],
      skipped: [],
    };
    const board = await mountBoard<void>(
      (_tui, _theme, _keybindings, done) => createTaskKanban(data, PLAIN_STYLE, done),
      { cols: 40, rows: 12 },
    );
    const screen = board.screen();
    expect(screen).toContain("TODO");
    expect(screen).toContain("DOING");
    expect(screen).toContain("T-1");
    expect(screen).toContain("esc close");

    await board.press("escape");
    await expect(board.done).resolves.toBeUndefined();
    board.dispose();
  });
});
