/**
 * test/e2e/board-flows — real jardopi boards driven through the VT harness.
 *
 * Proves the rig against shipping code: the core picker (`pickValue`) mounted via
 * `ctx.ui.custom` (arrow/enter/escape), and the jardopi-tasks Kanban
 * (`createTaskKanban`). Every assertion reads `viewport()` — the emulated screen
 * grid after a real differential render — not the component's own `render()`.
 *
 * ── SGR-1006 mouse: jardopi decodes it at the board seam ──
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
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { SelectItem, SelectListTheme } from "@earendil-works/pi-tui";
import {
  mountBoard as mountCoreBoard,
  type MouseRegionTarget,
  pickValue,
} from "../../core/index.ts";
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

describe("centered tap-select (T-358) — opt-in click-only mouse on a centered board", () => {
  const rows = ["one", "two", "three"];

  /** A minimal centered board whose inner exposes a frame-local MouseRegionTarget. */
  function tapBoard(ctx: Pick<ExtensionContext, "ui">): Promise<string | undefined> {
    return mountCoreBoard<string | undefined>(
      ctx,
      (done) => {
        const target: MouseRegionTarget = {
          hitTest: (row) => (row >= 0 && row < rows.length ? row : undefined),
          scrollBy: (): void => {},
          hover: (): void => {},
          activate: (index): void => done(rows[index]),
        };
        return {
          render: (): string[] => rows,
          invalidate: (): void => {},
          handleInput: (): void => {},
          mouseTarget: target,
        };
      },
      { height: "centered", tapSelect: true, title: "tap", legend: () => ["esc close · q close"] },
    );
  }

  it("a left-tap on a framed row activates it (frame-offset aware)", async () => {
    const { board, result } = await mountViaCustom<string | undefined>(tapBoard, {
      cols: 40,
      rows: 20,
    });
    // Card top rule = screen row 0, leading blank body row = row 1, first item = row 2.
    // A tap at wire row 4 → 0-based row 3 → minus the 2-row frame chrome → inner row 1.
    await board.send("\x1b[<0;5;4M");
    await expect(result).resolves.toBe("two");
    board.dispose();
  });

  it("a tap inside the frame chrome (above the list) selects nothing", async () => {
    const { board } = await mountViaCustom<string | undefined>(tapBoard, { cols: 40, rows: 20 });
    // Wire row 1 → 0-based row 0 → inside the 2-row chrome → no activation.
    await board.send("\x1b[<0;5;1M");
    let settled = false;
    void board.done.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      },
    );
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(settled).toBe(false);
    board.dispose();
  });
});

describe("jardopi-tasks Kanban (createTaskKanban)", () => {
  it("stacks status sections + cards on a narrow phone width (40 cols); any key dismisses", async () => {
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
    // Narrow width (40 cols) is what drives the vertical stack; the viewport is
    // given ample rows so the whole stacked board is visible to assert on.
    const board = await mountBoard<void>(
      (_tui, _theme, _keybindings, done) => createTaskKanban(data, PLAIN_STYLE, done),
      { cols: 40, rows: 24 },
    );
    const screen = board.screen();
    expect(screen).toContain("TODO");
    expect(screen).toContain("DOING");
    expect(screen).toContain("T-1");
    // At 40 cols three MIN_COLUMN=18 columns can't sit side-by-side, so the
    // kanban stacks each status vertically (T-360). The "esc close" legend is
    // owned by the centered frame in production, so this unframed direct mount
    // emits no inline hint of its own.
    expect(screen).not.toContain("esc close");

    // Any key dismisses — including T-358's `q`-close (the phone-friendly Esc).
    await board.send("q");
    await expect(board.done).resolves.toBeUndefined();
    board.dispose();
  });
});
