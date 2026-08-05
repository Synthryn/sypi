import {
  Container,
  getKeybindings,
  matchesKey,
  type PointerIntent,
  type RenderContext,
  truncateToWidth,
  visibleWidth,
} from "@synthryn/sypi-tui";
import {
  effectiveStatuslineOrder,
  moveStatuslineSegment,
  statuslineSegmentGroups,
  STATUSLINE_ORDER_IDS,
  STATUSLINE_ORDER_NONE,
  STATUSLINE_SEGMENT_LABELS,
  toggleStatuslineSegment,
} from "../../../core/tui/statusline/statusline-order.ts";
import {
  ICONS,
  paint,
  renderHud,
  type HudState,
  type HudStyle,
  type UsageReading,
} from "../../../core/tui/statusline/controller.ts";
import type { StatuslineSettings } from "../../../core/tui/statusline/statusline-state.ts";
import { theme } from "../theme/theme.ts";

const MAX_VISIBLE = 12;
const ACTION_GAP = "   ";
const ACTION_INDENT = 2;

/** How the editor lists the segments: by category (find one) or by display
 *  order (reorder one and watch the row move). */
type EditorView = "category" | "order";

/** A rendered list row: either a category heading or a segment. */
type EditorRow =
  | { readonly kind: "header"; readonly label: string }
  | { readonly kind: "segment"; readonly id: string };

/** A clickable footer action, mirroring a key the legend advertises. */
interface EditorAction {
  readonly id: string;
  readonly text: string;
  readonly run: () => void;
}

/** Legend wordings, widest first. The settings pane hands the submenu roughly
 *  half the terminal, so the full wording is cut on an 80-column terminal; a
 *  cut legend hides the very keys it exists to teach. */
const LEGENDS: readonly (readonly [string, string])[] = [
  [
    "space/enter or click toggles  shift+↑/↓ or [/] moves the selected segment",
    "v switches category/order view  c restores defaults  esc back",
  ],
  ["space/enter toggles · shift+↑↓ or [/] moves", "v view · c defaults · esc back"],
  ["space toggles · shift+↑↓ moves", "v view · esc back"],
];

/** Legend while the order is pinned elsewhere: only the harmless keys. */
const LOCKED_LEGEND = "v switches category/order view  esc back";

export interface StatuslineOrderEditorOptions {
  /** Name of the profile whose statusline.order these edits target. */
  readonly profile: string;
  /** Currently-listed segment ids; empty means the built-in default order. */
  readonly order: readonly string[];
  /** Persist the whitelist; an empty array restores the built-in default. */
  readonly setOrder: (order: readonly string[]) => void;
  /** Set when the shown order comes from a layer this editor does not write
   *  (a project profile pin): the editor lists it read-only and says so, rather
   *  than writing a file the user is not looking at for no visible effect. */
  readonly pinnedBy?: string;
  /** Live snapshot of the effective statusline toggles + thresholds. The
   *  preview gates the same segments the live HUD gates, so toggling
   *  tempo/usageLimit/etc. is reflected immediately. */
  readonly settings: () => StatuslineSettings;
  /** Active model label for the preview's model cell (`provider/id`). */
  readonly modelName?: string;
  /** Close the submenu, optionally reporting the new segment summary. */
  readonly done: (selectedValue?: string) => void;
}

/** Theme slice the pure HUD renderer needs, bound to the live settings theme. */
const PREVIEW_HUD_STYLE: HudStyle = {
  fg: (color, text) => theme.fg(color, text),
  bg: (bg, text) => theme.bg(bg, text),
};

/** Row label for the settings list: `default` when every segment shows. */
export function statuslineOrderSummary(order: readonly string[]): string {
  const count = effectiveStatuslineOrder(order).length;
  return count === STATUSLINE_ORDER_IDS.length ? "default" : `${count} shown`;
}

/**
 * Statusline segment editor. The 21 configurable ids are listed by category
 * (what the segment reports) so a segment can be found by where it belongs, or
 * by display order (`v`) so a reorder visibly moves its row. Space/enter/click
 * toggles membership, shift+↑/↓ — or `[`/`]`, or the footer buttons — moves the
 * selected segment, `c` restores the built-in default order (an empty
 * whitelist), and every mutation persists through the host seam. When another
 * layer pins the order, the same list is shown read-only with the reason.
 */
export class StatuslineOrderSubmenu extends Container {
  private readonly profile: string;
  private readonly modelName: string | undefined;
  private readonly setOrder: (order: readonly string[]) => void;
  private readonly done: (selectedValue?: string) => void;
  private readonly settings: () => StatuslineSettings;
  private readonly pinnedBy: string | undefined;
  private order: readonly string[];
  private view: EditorView = "category";
  private selectedId: string;
  private scrollTop = 0;

  constructor(options: StatuslineOrderEditorOptions) {
    super();
    this.profile = options.profile;
    this.modelName = options.modelName;
    this.order = options.order;
    this.setOrder = options.setOrder;
    this.done = options.done;
    this.settings = options.settings;
    this.pinnedBy = options.pinnedBy;
    this.selectedId = firstSegmentId(this.rows());
  }

  handleInput(data: string): void {
    const keybindings = getKeybindings();
    if (keybindings.matches(data, "tui.select.cancel")) {
      this.close();
      return;
    }
    // Move is checked before plain selection so a shift-modified arrow never
    // falls through to the unmodified binding.
    if (matchesKey(data, "shift+up") || data === "[") {
      this.move(-1);
      return;
    }
    if (matchesKey(data, "shift+down") || data === "]") {
      this.move(1);
      return;
    }
    if (data === "v" || data === "V") {
      this.toggleView();
      return;
    }
    if (data === "c" || data === "C") {
      this.clearOrder();
      return;
    }
    if (keybindings.matches(data, "tui.select.up")) {
      this.moveSelection(-1);
      return;
    }
    if (keybindings.matches(data, "tui.select.down")) {
      this.moveSelection(1);
      return;
    }
    if (data === " " || keybindings.matches(data, "tui.select.confirm") || data === "\n") {
      this.toggle();
    }
  }

  override render(width: number, context?: RenderContext): string[] {
    const lines = [
      theme.bold(theme.fg("accent", truncateToWidth(`statusline · ${this.profile}`, width, ""))),
      ...this.headerLines(width),
      "",
      ...this.previewLines(width),
      "",
    ];
    const rows = this.rows();
    this.clampScroll(rows);
    const effective = this.effective();
    const end = Math.min(this.scrollTop + MAX_VISIBLE, rows.length);
    for (let index = this.scrollTop; index < end; index += 1) {
      const row = rows[index];
      if (row === undefined) continue;
      if (row.kind === "header") {
        lines.push(truncateToWidth(theme.fg("muted", `  ${row.label}`), width, ""));
        continue;
      }
      const id = row.id;
      const selected = id === this.selectedId;
      const position = effective.includes(id)
        ? String(effective.indexOf(id) + 1).padStart(2, "0")
        : "--";
      const enabled = position !== "--";
      const cursor = selected ? theme.fg("accent", "→") : theme.fg("dim", " ");
      const positionText = theme.fg(enabled ? "muted" : "dim", position);
      const nameText = selected ? theme.bold(theme.fg("text", id)) : theme.fg("text", id);
      const labelText = theme.fg("dim", STATUSLINE_SEGMENT_LABELS[id] ?? "");
      const markerText = theme.fg(enabled ? "success" : "dim", enabled ? "on" : "off");
      lines.push(
        truncateToWidth(
          `${cursor} ${positionText} ${nameText}  ${labelText}   ${markerText}`,
          width,
          "",
        ),
      );
      context?.publish({
        id: `statusline-item-${id}`,
        column: 0,
        row: lines.length - 1,
        width: Math.max(1, width),
        height: 1,
        handlePointer: (intent) => this.handlePointerIntent(id, intent),
      });
    }
    lines.push(...this.actionLines(width, lines.length, context));
    lines.push(theme.fg("dim", `  ${this.statusText(effective)}`));
    return lines;
  }

  /** The two lines under the title: the key legend, or — when the order is
   *  pinned elsewhere — why nothing here can be changed. */
  private headerLines(width: number): readonly string[] {
    if (this.pinnedBy === undefined) {
      return legendFor(width).map((line) => theme.fg("muted", truncateToWidth(line, width, "")));
    }
    return [
      theme.fg("warning", truncateToWidth(this.lockNotice(), width, "…")),
      theme.fg("muted", truncateToWidth(LOCKED_LEGEND, width, "")),
    ];
  }

  /** Why the editor refuses to write, naming the file that wins instead. */
  private lockNotice(): string {
    return `read-only · this project pins statusline.order in ${this.pinnedBy ?? ""}`;
  }

  /** Footer buttons: every mutation the legend names, reachable by pointer.
   *  A pinned order keeps only the view switch — the rest cannot apply. */
  private actionLines(
    width: number,
    row: number,
    context: RenderContext | undefined,
  ): readonly string[] {
    const viewAction: EditorAction = {
      id: "statusline-view",
      text: this.view === "category" ? "order view" : "category view",
      run: () => this.toggleView(),
    };
    const candidates: readonly EditorAction[] =
      this.pinnedBy !== undefined
        ? [viewAction]
        : [
            { id: "statusline-move-up", text: "↑ move up", run: () => this.move(-1) },
            { id: "statusline-move-down", text: "↓ move down", run: () => this.move(1) },
            viewAction,
            { id: "statusline-defaults", text: "restore defaults", run: () => this.clearOrder() },
          ];
    // A half-drawn button is not clickable in the part that got cut, so the
    // row keeps only the buttons that fit whole (move always leads).
    const shown: EditorAction[] = [];
    let column = ACTION_INDENT;
    for (const action of candidates) {
      const actionWidth = visibleWidth(action.text);
      if (shown.length > 0 && column + actionWidth > width) break;
      shown.push(action);
      context?.publish({
        id: action.id,
        column,
        // The blank spacer this returns comes first, so the buttons sit one
        // row below the caller's cursor.
        row: row + 1,
        width: Math.max(1, Math.min(actionWidth, Math.max(1, width - column))),
        height: 1,
        handlePointer: (intent) => {
          if (intent.kind === "activate") action.run();
        },
      });
      column += actionWidth + visibleWidth(ACTION_GAP);
    }
    const text = `${" ".repeat(ACTION_INDENT)}${shown.map((action) => action.text).join(ACTION_GAP)}`;
    return ["", truncateToWidth(theme.fg("dim", text), width, "")];
  }

  /** Where the selection sits in the persisted order, and in which view. */
  private statusText(effective: readonly string[]): string {
    const position = effective.indexOf(this.selectedId);
    const place =
      position === -1 ? "hidden" : `position ${position + 1}/${STATUSLINE_ORDER_IDS.length}`;
    const view = `${this.view} view`;
    return this.pinnedBy === undefined
      ? `${this.selectedId} · ${place} · ${view}`
      : `${this.selectedId} · ${place} · ${view} · read-only`;
  }

  /** Rows for the active view; every segment appears exactly once in both. */
  private rows(): readonly EditorRow[] {
    return this.view === "category" ? categoryRows() : orderRows(this.effective());
  }

  /** The whitelist the HUD renders from; an empty editor order means defaults. */
  private effective(): readonly string[] {
    return effectiveStatuslineOrder(this.order);
  }

  /**
   * A live preview of the configured statusline, rendered by the same pure
   * `renderHud` + `paint` path the footer uses. The real order, profile, and
   * model flow in; segments that would otherwise sit empty get representative
   * sample values so every toggle and reorder is immediately visible.
   */
  private previewLines(width: number): string[] {
    const now = Date.now();
    const state = previewHudState(
      this.profile,
      this.modelName,
      this.settings(),
      this.effective(),
      now,
    );
    const rendered = paint(renderHud(state, now, width), PREVIEW_HUD_STYLE).slice(0, 3);
    const count = this.effective().length;
    return [
      theme.fg("dim", `preview · ${count}/${STATUSLINE_ORDER_IDS.length} shown · sample values`),
      ...rendered,
    ];
  }

  private persist(next: readonly string[]): void {
    this.order = next;
    this.setOrder([...next]);
  }

  private toggle(): void {
    if (this.pinnedBy !== undefined) return;
    const next = toggleStatuslineSegment(this.effective(), this.selectedId);
    // Hiding the last segment must leave the statusline empty. A bare [] reads
    // back as "use the built-in default", which would turn every segment on.
    this.persist(next.length === 0 ? [STATUSLINE_ORDER_NONE] : next);
  }

  /** Move the selection one slot in the persisted order. A hidden segment has
   *  no slot, and an edge move is a no-op, so neither writes. */
  private move(delta: -1 | 1): void {
    if (this.pinnedBy !== undefined) return;
    const current = this.effective();
    if (!current.includes(this.selectedId)) return;
    const next = moveStatuslineSegment(current, this.selectedId, delta);
    if (next.length === current.length && next.every((id, index) => id === current[index])) return;
    // Category rows are a fixed grouping, so a reorder cannot show up in them:
    // the swap would happen off-screen against another category's segment.
    // Switch to the view whose rows are the order being changed, then move.
    if (this.view === "category") this.setView("order");
    this.persist(next);
  }

  private clearOrder(): void {
    if (this.pinnedBy !== undefined || this.order.length === 0) return;
    this.persist([]);
  }

  private toggleView(): void {
    this.setView(this.view === "category" ? "order" : "category");
  }

  private setView(view: EditorView): void {
    this.view = view;
    this.scrollTop = 0;
  }

  private moveSelection(delta: -1 | 1): void {
    const ids = this.rows().flatMap((row) => (row.kind === "segment" ? [row.id] : []));
    if (ids.length === 0) return;
    const current = ids.indexOf(this.selectedId);
    const next = (current === -1 ? 0 : current + delta + ids.length) % ids.length;
    this.selectedId = ids[next] ?? this.selectedId;
  }

  private handlePointerIntent(id: string, intent: PointerIntent): void {
    switch (intent.kind) {
      case "hover":
        this.selectedId = id;
        return;
      case "activate":
        this.selectedId = id;
        this.toggle();
        return;
      case "dismiss":
        this.close();
        return;
      case "scroll":
        this.moveSelection(intent.delta);
        return;
    }
  }

  /** Keep the selected row inside the window, showing its heading when the row
   *  sits directly under one. */
  private clampScroll(rows: readonly EditorRow[]): void {
    const index = rows.findIndex((row) => row.kind === "segment" && row.id === this.selectedId);
    if (index === -1) return;
    const anchor = rows[index - 1]?.kind === "header" ? index - 1 : index;
    if (anchor < this.scrollTop) this.scrollTop = anchor;
    if (index >= this.scrollTop + MAX_VISIBLE) this.scrollTop = index - MAX_VISIBLE + 1;
    this.scrollTop = Math.max(0, Math.min(this.scrollTop, Math.max(0, rows.length - MAX_VISIBLE)));
  }

  /** Close and report the current order so the settings row refreshes. */
  private close(): void {
    this.done(statuslineOrderSummary(this.order));
  }
}

/** The widest legend that fits whole; the shortest when none does. */
function legendFor(width: number): readonly [string, string] {
  const fits = LEGENDS.find((legend) => legend.every((line) => visibleWidth(line) <= width));
  return fits ?? LEGENDS[LEGENDS.length - 1] ?? ["", ""];
}

/** Category view: a heading per category, then that category's segments. */
function categoryRows(): readonly EditorRow[] {
  return statuslineSegmentGroups().flatMap((group) => [
    { kind: "header", label: group.label } as const,
    ...group.ids.map((id) => ({ kind: "segment", id }) as const),
  ]);
}

/** Order view: the shown segments in display order, then the hidden ones. */
function orderRows(effective: readonly string[]): readonly EditorRow[] {
  const hidden = STATUSLINE_ORDER_IDS.filter((id) => !effective.includes(id));
  return [
    { kind: "header", label: `shown · ${effective.length}` } as const,
    ...effective.map((id) => ({ kind: "segment", id }) as const),
    ...(hidden.length === 0
      ? []
      : [
          { kind: "header", label: `hidden · ${hidden.length}` } as const,
          ...hidden.map((id) => ({ kind: "segment", id }) as const),
        ]),
  ];
}

function firstSegmentId(rows: readonly EditorRow[]): string {
  for (const row of rows) if (row.kind === "segment") return row.id;
  return STATUSLINE_ORDER_IDS[0] ?? "";
}

/**
 * Representative HUD state for the preview: every configurable segment carries
 * a plausible value so toggling any one of them changes the rendered lines.
 * The segment-gating flags (tempo/latency/usageLimit/contextMeter/follow/
 * egress + thresholds) come from the LIVE `StatuslineSettings`, matching the
 * real HUD's profile-gated build — the preview shows exactly what the footer
 * would. Elapsed time derives from `now` so the preview stays deterministic
 * per paint.
 */
function previewHudState(
  profile: string,
  modelName: string | undefined,
  settings: StatuslineSettings,
  order: readonly string[],
  now: number,
): HudState {
  const usage: UsageReading[] = [
    {
      label: "Anthropic",
      icon: ICONS.claude,
      windows: [
        { label: "5h", utilization: 42, resetsAt: now + 45 * 60_000 },
        { label: "7d", utilization: 18 },
      ],
      observedAt: now - 4 * 60_000,
      wasStale: false,
    },
  ];
  return {
    modelName: modelName ?? "no model selected",
    modelIcon: ICONS.claude,
    effort: "medium",
    contextPercent: 42,
    contextWindow: 200_000,
    tokensUp: 12_400,
    tokensDown: 48_100,
    cacheHitPercent: 87,
    costUsd: 1.24,
    tps: 38,
    subagentTps: 12,
    ...(settings.tempo ? { tempo: { ttftMs: 420, tps: 38 } } : {}),
    profile,
    dir: "~/work/sypi",
    branch: "settings-preview",
    unpushed: 2,
    diff: { files: 3, insertions: 24, deletions: 6 },
    sessionStartMs: now - 42 * 60_000,
    ...(settings.latency ? { lastTurnMs: 1_850 } : {}),
    activeAgent: "frontier",
    agentsPill: "2 live",
    usage,
    ...(settings.usageLimit ? { usageLimit: true } : {}),
    ...(settings.follow ? { follow: "src/settings.ts:214" } : {}),
    ...(settings.egress ? { egress: { count: 3, newHost: "api.openai.com" } } : {}),
    ...(settings.contextMeter
      ? { contextMeter: true, contextThresholds: settings.contextThresholds }
      : {}),
    ...(settings.usageThresholdsSet ? { usageThresholds: settings.usageThresholds } : {}),
    order,
  };
}
