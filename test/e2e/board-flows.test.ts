/**
 * test/e2e/board-flows — real jardopi boards driven through the VT harness.
 *
 * Proves the rig against shipping code: the core picker (`pickValue`) mounted via
 * `ctx.ui.custom` (arrow/enter/escape), and the jardopi-tasks Kanban
 * (`createTaskKanban`). Every assertion reads `viewport()` — the emulated screen
 * grid after a real differential render — not the component's own `render()`.
 *
 * ── SGR-1006 mouse: VERDICT = NOT DECODED → mouse tests SKIPPED (not faked) ──
 * Investigated per the ticket (pi-tui `stdin-buffer.js` + `keys.js` + `tui.js`):
 *   • `stdin-buffer.js` RECOGNISES SGR-1006 (`ESC[<b;x;y[Mm]`) and legacy
 *     (`ESC[M …`) mouse reports, but ONLY to buffer/split a batched read into one
 *     whole event — it never decodes button/coordinate/wheel semantics.
 *   • `keys.js` `parseKey` has NO mouse branch (only Kitty `…u` / functional `…~`
 *     / standard keys); there is no `MouseEvent` type anywhere.
 *   • `tui.js` `handleInput` forwards the raw bytes straight to
 *     `focusedComponent.handleInput(data)` — no mouse dispatch, no `onMouse`.
 *   • No consumer decodes them: `SelectList` (its "scroll" is list paging, not a
 *     wheel), core `board`/`picker`, and jardopi boards ignore mouse bytes.
 * Feeding `ESC[<0;C;RM` would therefore produce NO observable behavior, so a
 * mouse assertion would assert nothing real. Per the ticket ("do NOT fake it"),
 * mouse coverage is skipped below and revisited only if pi-tui grows a decoder.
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

  // SGR-1006 mouse is not decoded by pi-tui (see file header) — nothing to drive.
  it.skip("wheel/click via SGR-1006 bytes — pi-tui has no mouse decoder", () => {});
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
