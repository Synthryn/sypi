/**
 * jardopi-subagents/drilldown — the `alt+a` live monitor overlay.
 *
 * "Go into" the running agents: the `alt+a` keybind opens an anchored overlay
 * (like the `/agents` picker) listing every agent this session — running AND
 * finished — with the hovered agent's live detail + a rolling **activity tail**
 * below it. Enter opens a scrollable read-mode pane of a settled agent's full
 * output (`agentOutputText`); `x` aborts a running one; `m`/`p` merge or prune a
 * finished isolated agent from the board (the outcome shows as a transient
 * notice, the run then living on in the session history log). The tail is parsed from the child's own `--mode json` stdout — the
 * same stream usage.ts drains — so it costs no extra tokens: each `message_end`
 * assistant event carries `content: (TextContent | ThinkingContent | ToolCall)[]`
 * (pi-ai types.d.ts:276), and we surface its tool calls (`chevron name target`)
 * and text as readable lines. Everything external is Typebox-gated, never trusted
 * raw. Glyphs are Nerd Font (nf-fa), colours are maple tokens via `fg`, and every
 * line is width-clamped (core `clampLines`) so the overlay can never overflow.
 *
 * Pure helpers (`extractTailLines`, `renderAgentDetail`, `agentOutputText`) test
 * without a terminal; the interactive `createDrilldown` wraps a pi-tui
 * `SelectList` for robust arrow/esc handling (plus a read-mode scroll) and a poll
 * tick that keeps the tail + elapsed live.
 */
import { Type } from "typebox";
import { Check } from "typebox/value";
import type {
  Component,
  SelectItem,
  SelectListLayoutOptions,
  SelectListTheme,
} from "@earendil-works/pi-tui";
import { SelectList } from "@earendil-works/pi-tui";
import { clampLines, rule } from "../../core/index.ts";
// Heavy tui component — type-only in the barrel (T-357); values deep-imported.
import { clampScrollOffset, scrollRegion } from "../../core/tui/scroll.ts";
import type { AgentRecord, MergeResult } from "./manager.ts";
import { type Fg, formatElapsed, statusColor, statusGlyph, statusLabel } from "./widget.ts";

/** nf-fa chevron-right (U+F054) — the tail's tool-action bullet. */
export const TAIL_BULLET = "";
/** Longest single tail/task line kept; the render clamp trims further. */
const MAX_LINE = 100;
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
export const DRILL_HINT = "↑↓ select · enter open · x abort · m merge · p prune · q/esc close";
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Flatten whitespace, trim, and cap so a tail line stays one readable row. */
function collapse(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > MAX_LINE ? `${flat.slice(0, MAX_LINE - 1)}…` : flat;
}

/** First non-empty string argument that names what a tool acted on. */
function toolTarget(args: unknown): string {
  if (!isRecord(args)) return "";
  for (const key of ["path", "file", "command", "pattern", "query", "url"]) {
    const value = args[key];
    if (typeof value === "string" && value.trim() !== "") return collapse(value);
  }
  return "";
}

/** A child `message_end` assistant envelope — content validated loosely so an
 *  unknown block type (thinking, images) is skipped, never rejecting the line. */
const TailEnvelope = Type.Object({
  type: Type.Literal("message_end"),
  message: Type.Object({
    role: Type.Literal("assistant"),
    content: Type.Array(Type.Unknown()),
  }),
});

/**
 * Parse one child JSON-mode stdout line into readable activity lines: a bullet +
 * name + target per tool call, and the assistant's text. `[]` for the session
 * header, non-assistant events, and malformed lines (external input → gated).
 */
export function extractTailLines(line: string): string[] {
  const trimmed = line.trim();
  if (trimmed === "") return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return [];
  }
  if (!Check(TailEnvelope, parsed)) return [];
  const out: string[] = [];
  for (const block of parsed.message.content) {
    if (!isRecord(block)) continue;
    const kind = block["type"];
    if (kind === "toolCall") {
      const name = block["name"];
      if (typeof name !== "string" || name === "") continue;
      const target = toolTarget(block["arguments"]);
      out.push(target === "" ? `${TAIL_BULLET} ${name}` : `${TAIL_BULLET} ${name} ${target}`);
    } else if (kind === "text") {
      const text = block["text"];
      if (typeof text !== "string") continue;
      const oneLine = collapse(text);
      if (oneLine !== "") out.push(oneLine);
    }
  }
  return out;
}

/**
 * The full (uncollapsed) text of a `message_end` assistant event — the child's
 * final-answer capture keeps the LAST one seen on the stream. Returns
 * `undefined` for non-assistant events, tool-call-only messages, and malformed
 * lines, so the capture always holds the latest assistant message WITH text.
 */
export function extractAssistantText(line: string): string | undefined {
  const trimmed = line.trim();
  if (trimmed === "") return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return undefined;
  }
  if (!Check(TailEnvelope, parsed)) return undefined;
  const parts: string[] = [];
  for (const block of parsed.message.content) {
    if (!isRecord(block) || block["type"] !== "text") continue;
    const text = block["text"];
    if (typeof text === "string" && text.trim() !== "") parts.push(text);
  }
  const joined = parts.join("\n").trim();
  return joined === "" ? undefined : joined;
}

/**
 * The detail panel for one agent: a coloured status head (glyph · name · label ·
 * elapsed), the task, an optional one-line settings summary (model · effort ·
 * tools · source, when the caller resolves one), then the last
 * {@link DETAIL_TAIL_ROWS} activity lines. Pure + injected `fg`, so it tests via
 * a marker fn without a real Theme.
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
 * The live-monitor overlay: a `SelectList` of the open-time agents (Esc closes,
 * arrows move) with the hovered agent's live detail + tail rendered below, and
 * `x` aborting a running selection. A poll tick keeps the tail + elapsed moving;
 * `dispose` clears it when the overlay closes.
 */
export function createDrilldown(deps: DrilldownDeps): Component & { dispose(): void } {
  const items: SelectItem[] = deps.records.map((r) => ({
    value: r.id,
    label: r.name,
    description: r.task,
  }));
  const list = new SelectList(items, DRILL_MAX_VISIBLE, deps.listTheme, DRILL_LAYOUT);
  list.onSelect = (): void => {
    // enter = no-op: the hovered agent's detail already shows below the list.
  };
  list.onCancel = (): void => {
    deps.done(undefined);
  };
  const timer = setInterval(deps.requestRender, DRILL_TICK_MS);
  timer.unref?.();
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
      deps.requestRender();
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
        if (selectedRecord() !== undefined) {
          readMode = true;
          scroll = 0;
          deps.requestRender();
        }
        return;
      }
      // A navigation key moves the selection, so the stale action notice goes.
      notice = undefined;
      list.handleInput(data);
    },
    invalidate(): void {
      list.invalidate();
    },
    dispose(): void {
      clearInterval(timer);
    },
  };
}
