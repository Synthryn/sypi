/**
 * sypi-subagents/drilldown — the `alt+a` live details board.
 *
 * "Go into" the running agents: the `alt+a` keybind opens a centered board
 * (like the `/agents` picker) listing every agent this session — running AND
 * finished — with the hovered agent's live detail + a rolling **activity tail**
 * below it. Enter opens a scrollable read-mode pane of a settled agent's full
 * output (`agentOutputText`); `x` aborts a running one; `m`/`p` merge or prune a
 * finished isolated agent from the board (the outcome shows as a transient
 * notice, the run then living on in the session history log). The activity
 * tail itself is parsed in `core/subagents/stream`; this file only paints it.
 * Glyphs are Nerd Font (nf-fa), colours are maple tokens via `fg`, and every
 * line is width-clamped (core `clampLines`) so the overlay can never overflow.
 *
 * Pure helpers (`renderAgentDetail`, `agentOutputText`) test without a
 * terminal; the interactive `createDrilldown` wraps a pi-tui `SelectList` for
 * robust arrow/esc handling (plus a read-mode scroll) and a poll tick that
 * keeps the tail + elapsed live.
 */
import type { SelectItem, SelectListLayoutOptions, SelectListTheme } from "@synthryn/sypi-tui";
import { SelectList } from "@synthryn/sypi-tui";
import { clampLines } from "../../core/width.ts";
import { rule } from "../../core/tui/frame.ts";
import { clampScrollOffset, scrollRegion } from "../../core/tui/scroll.ts";
import type { AgentRecord, MergeResult } from "../../core/subagents/index.ts";
import { collapse } from "../../core/subagents/index.ts";
import { type Fg, formatElapsed, statusColor, statusGlyph, statusLabel } from "./widget.ts";

/** Public board factories accept components; this optional structural seam keeps
 * legacy hosts able to route pointer input without importing root board code. */
type DrilldownComponent = {
  render(width: number): string[];
  handleInput?(data: string): void;
  invalidate(): void;
  dispose(): void;
  readonly mouseTarget?: {
    hitTest(row: number): number | undefined;
    scrollBy(delta: number): void;
    hover(index: number): void;
    activate(index: number): void;
  };
};

/** Tail rows shown in the detail panel (newest last). */
const DETAIL_TAIL_ROWS = 8;
const DRILL_MAX_VISIBLE = 8;
const DRILL_LAYOUT: SelectListLayoutOptions = {
  minPrimaryColumnWidth: 12,
  maxPrimaryColumnWidth: 24,
};
/** Poll cadence that keeps the tail + elapsed live while the overlay is open. */
const DRILL_TICK_MS = 500;
const DRILL_SEP_WIDTH = 48;
/** One-line key hint under the detail panel (arrows + · are policy-legal). */
export const DRILL_HINT = "↑↓/mouse · enter/click open · x stop · m merge · p prune · q/esc close";
/** Key hint under the read-mode output pane. */
export const READ_HINT = "↑↓ scroll · q/esc back";
/** Rows of a settled agent's output shown at once in read mode (scroll for more). */
const READ_WINDOW = 16;
/** Raw terminal byte sequences handled directly in read mode. */
const KEY_ESC = "\u001b";
const KEY_UP = "\u001b[A";
const KEY_DOWN = "\u001b[B";
const KEY_PGUP = "\u001b[5~";
const KEY_PGDN = "\u001b[6~";
const KEY_ENTER = "\r";

/** Map a visible SelectList row to its item index without relying on root TUI internals. */
function visibleItemIndex(
  row: number,
  selectedIndex: number,
  count: number,
  maxVisible: number,
): number | undefined {
  if (count <= 0 || row < 0) return undefined;
  const start = Math.max(
    0,
    Math.min(selectedIndex - Math.floor(maxVisible / 2), Math.max(0, count - maxVisible)),
  );
  if (row >= Math.min(maxVisible, count)) return undefined;
  const index = start + row;
  return index < count ? index : undefined;
}

/**
 * The detail panel for one agent: a coloured status head (glyph · name ·
 * label · elapsed), the task, an optional settings summary, then the last
 * {@link DETAIL_TAIL_ROWS} activity lines. Pure + injected `fg`.
 */
export function renderAgentDetail(
  record: AgentRecord,
  now: number,
  fg: Fg,
  settings?: string,
): string[] {
  const color = statusColor(record.status);
  const meta = fg(
    "dim",
    `${statusLabel(record.status)} · ${formatElapsed(now - record.startedAt)}`,
  );
  const lines = [
    `${fg(color, statusGlyph(record.status))} ${fg(color, record.name)}  ${meta}`,
    fg("dim", `task  ${collapse(record.task)}`),
  ];
  if (settings !== undefined && settings !== "") lines.push(fg("dim", settings));
  const tail = record.tail ?? [];
  if (tail.length === 0) {
    lines.push(fg("dim", "(no activity yet)"));
  } else {
    for (const entry of tail.slice(-DETAIL_TAIL_ROWS)) lines.push(fg("dim", entry));
  }
  return lines;
}

/**
 * Hard-wrap plain text to `width` for the read-mode output pane: split on
 * newlines, expand tabs, then break any over-long line into column-sized chunks
 * so nothing overflows (the caller also width-clamps).
 */
function wrapText(text: string, width: number): string[] {
  const col = Math.max(1, width);
  const out: string[] = [];
  for (const raw of text.split("\n")) {
    const line = raw.replace(/\t/g, "  ");
    if (line.length <= col) {
      out.push(line);
      continue;
    }
    for (let i = 0; i < line.length; i += col) out.push(line.slice(i, i + col));
  }
  return out;
}

/**
 * The text shown in read mode: a settled agent's captured final answer,
 * else its live activity so far, else a placeholder.
 */
export function agentOutputText(record: AgentRecord): string {
  if (record.result !== undefined && record.result.trim() !== "") return record.result;
  const tail = record.tail ?? [];
  if (tail.length > 0) return tail.join("\n");
  return "(no output yet)";
}

/** What the overlay needs from the caller — all seams, so it tests headless. */
export interface DrilldownDeps {
  /** Agents listed when the overlay opened (list membership is a snapshot). */
  records: readonly AgentRecord[];
  /** Live lookup for the selected agent's current status + tail. */
  status: (id: string) => AgentRecord | undefined;
  now: () => number;
  /** Abort a running agent (manager.cancel). */
  cancel: (id: string) => void;
  /** Merge a finished isolated agent's worktree, then clear its live record
   *  (manager.merge). Absent ⇒ merge disabled (the key is a no-op). */
  merge?: (id: string) => Promise<MergeResult>;
  /** Discard a finished agent's record/worktree without merging (manager.prune).
   *  Absent ⇒ prune disabled (the key is a no-op). */
  prune?: (id: string) => Promise<MergeResult>;
  /** One-line settings summary for an agent by NAME (model · effort · tools ·
   *  source), resolved by the caller from the roster; absent ⇒ no settings row. */
  settings?: (name: string) => string | undefined;
  fg: Fg;
  listTheme: SelectListTheme;
  /** Re-render the overlay (tui.requestRender). */
  requestRender: () => void;
  /** Close the overlay (esc). */
  done: (result: undefined) => void;
}

/**
 * The live-monitor overlay: a `SelectList` of the open-time agents with the
 * hovered agent's live detail + tail rendered below, and `x` aborting a
 * running selection. A poll tick keeps the tail + elapsed moving.
 */
export function createDrilldown(deps: DrilldownDeps): DrilldownComponent {
  const items: SelectItem[] = deps.records.map((r) => ({
    value: r.id,
    label: r.name,
    description: r.task,
  }));
  const list = new SelectList(items, DRILL_MAX_VISIBLE, deps.listTheme, DRILL_LAYOUT);
  let selectedIndex = 0;
  list.onSelectionChange = (item): void => {
    const next = items.findIndex((candidate) => candidate.value === item.value);
    if (next >= 0) selectedIndex = next;
  };
  list.onCancel = (): void => {
    deps.done(undefined);
  };
  const timer = items.length === 0 ? undefined : setInterval(deps.requestRender, DRILL_TICK_MS);
  timer?.unref?.();
  // Read mode: enter opens the selected agent's full output in a scrollable pane
  // (esc returns to the list). `scroll` is the top row; render clamps it to range.
  let readMode = false;
  let scroll = 0;

  // A transient one-line result of the last merge/prune, shown under the detail
  // until the next navigation clears it (no standing state to persist).
  let notice: string | undefined;

  const selectedRecord = (): AgentRecord | undefined => {
    const id = list.getSelectedItem()?.value;
    return id === undefined ? undefined : deps.status(id);
  };

  const openSelected = (): void => {
    if (selectedRecord() === undefined) return;
    readMode = true;
    scroll = 0;
    deps.requestRender();
  };
  list.onSelect = openSelected;

  // Merge/prune the hovered finished agent from the board. Only settled agents
  // qualify (the manager also guards + reports why); the outcome shows as a
  // transient notice. The record then lives on in the history log, so the row
  // stays listed with its result reachable even after it's cleared.
  const runAction = (kind: "merge" | "prune"): void => {
    const record = selectedRecord();
    if (record === undefined) return;
    if (record.status === "running" || record.status === "needs-approval") {
      notice = `agent still running — ${kind} after it settles`;
      deps.requestRender();
      return;
    }
    const action = kind === "merge" ? deps.merge : deps.prune;
    if (action === undefined) return; // seam not wired — the key is a no-op
    const settled = kind === "merge" ? "merged" : "pruned";
    notice = `${kind}…`;
    void action(record.id).then((result) => {
      notice = result.ok
        ? result.noop === true
          ? `${settled} — no changes`
          : settled
        : `${kind} failed: ${result.reason ?? "unknown"}`;
      return deps.requestRender();
    });
    deps.requestRender();
  };

  return {
    render(width: number): string[] {
      const record = selectedRecord();
      if (readMode && record !== undefined) {
        const body = wrapText(agentOutputText(record), width);
        // The windowed read pane rides the shared scroll region: `clampScrollOffset`
        // keeps the stored top row in range, `scrollRegion` emits the visible slice.
        scroll = clampScrollOffset(scroll, body.length, READ_WINDOW);
        const visible = scrollRegion(() => body, { offset: scroll, budget: READ_WINDOW })(width);
        const color = statusColor(record.status);
        const head = `${deps.fg(color, statusGlyph(record.status))} ${deps.fg(color, record.name)}  ${deps.fg("dim", "output")}`;
        const last = Math.min(scroll + READ_WINDOW, body.length);
        const pos = deps.fg(
          "dim",
          `lines ${body.length === 0 ? 0 : scroll + 1}-${last} / ${body.length}`,
        );
        return clampLines([head, pos, ...visible, deps.fg("dim", READ_HINT)], width);
      }
      if (items.length === 0) {
        return clampLines(
          [
            deps.fg("dim", "no subagents this session"),
            deps.fg("dim", "start background work from /agents"),
            deps.fg("dim", DRILL_HINT),
          ],
          width,
        );
      }
      const detail =
        record === undefined
          ? [deps.fg("dim", "no agent selected")]
          : renderAgentDetail(record, deps.now(), deps.fg, deps.settings?.(record.name));
      const sep = deps.fg("dim", rule()(Math.min(Math.max(1, width), DRILL_SEP_WIDTH))[0] ?? "");
      const noticeLine = notice === undefined ? [] : [deps.fg("dim", notice)];
      return clampLines(
        [...list.render(width), sep, ...detail, ...noticeLine, deps.fg("dim", DRILL_HINT)],
        width,
      );
    },
    handleInput(data: string): void {
      if (readMode) {
        if (data === KEY_ESC) readMode = false;
        else if (data === KEY_UP || data === "k") scroll -= 1;
        else if (data === KEY_DOWN || data === "j") scroll += 1;
        else if (data === KEY_PGUP) scroll -= READ_WINDOW;
        else if (data === KEY_PGDN) scroll += READ_WINDOW;
        else return;
        deps.requestRender();
        return;
      }
      if (data === "x") {
        const record = selectedRecord();
        if (
          record !== undefined &&
          (record.status === "running" || record.status === "needs-approval")
        ) {
          deps.cancel(record.id);
          deps.requestRender();
        }
        return;
      }
      if (data === "m") {
        runAction("merge");
        return;
      }
      if (data === "p") {
        runAction("prune");
        return;
      }
      if (data === KEY_ENTER || data === "\n") {
        openSelected();
        return;
      }
      // A navigation key moves the selection, so the stale action notice goes.
      notice = undefined;
      list.handleInput(data);
    },
    invalidate(): void {
      list.invalidate();
    },
    mouseTarget: {
      hitTest: (row): number | undefined =>
        readMode
          ? undefined
          : visibleItemIndex(row, selectedIndex, items.length, DRILL_MAX_VISIBLE),
      scrollBy: (delta): void => {
        if (readMode) {
          scroll += delta;
        } else if (items.length > 0) {
          selectedIndex = Math.max(0, Math.min(selectedIndex + delta, items.length - 1));
          list.setSelectedIndex(selectedIndex);
        }
        deps.requestRender();
      },
      hover: (at): void => {
        if (readMode) return;
        selectedIndex = at;
        list.setSelectedIndex(at);
        deps.requestRender();
      },
      activate: (at): void => {
        if (readMode) return;
        selectedIndex = at;
        list.setSelectedIndex(at);
        openSelected();
      },
    },
    dispose(): void {
      if (timer !== undefined) clearInterval(timer);
    },
  };
}
