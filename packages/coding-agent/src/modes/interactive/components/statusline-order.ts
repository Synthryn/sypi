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
  statuslineSegmentDisplayName,
  statuslineSegmentGroups,
  STATUSLINE_SEGMENT_IDS,
  STATUSLINE_ORDER_NONE,
  STATUSLINE_SEGMENT_LABELS,
  toggleStatuslineSegment,
} from "../../../core/tui/statusline/statusline-order.ts";
import { paint, renderHud, type HudStyle } from "../../../core/tui/statusline/controller.ts";
import { Tabs, type TabPane } from "../../../core/tui/tabs.ts";
import type { StatuslineSettings } from "../../../core/tui/statusline/statusline-state.ts";
import { previewHudState } from "./statusline-order-preview.ts";
import { theme } from "../theme/theme.ts";

const MAX_VISIBLE = 12;
const ACTION_GAP = "   ";
const ACTION_INDENT = 2;

/** How the editor lists the segments: by category (tab between groups) or by
 *  display order (reorder one and watch the row move). */
type EditorView = "category" | "order";

/** A rendered list row: an order-view heading or a segment. */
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

/** Appended to the first legend line while the category view shows its tabs.
 *  The order view has no tabs, so its legend must not advertise keys the
 *  handler leaves unbound there. */
const TAB_HINT = "  ←→ tabs";

/** Legend while the order is pinned elsewhere: only the harmless keys. The
 *  tabbed spelling applies in the category view, whose tabs stay navigable. */
const LOCKED_LEGEND = "v switches category/order view  esc back";
const LOCKED_LEGEND_TABBED = "v switches category/order view  ←→ tabs  esc back";

/** Legend while a restore-defaults is armed: only confirm/cancel apply. */
const RESTORE_CONFIRM_LEGEND = "enter confirms · esc cancels";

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
  return count === STATUSLINE_SEGMENT_IDS.length ? "default" : `${count} shown`;
}

/**
 * Statusline segment editor. The 21 configurable ids are grouped into tabs by
 * category (what the segment reports) so a segment can be found by where it
 * belongs, or by display order (`v`) so a reorder visibly moves its row.
 * Space/enter/click toggles membership, shift+↑/↓ — or `[`/`]`, or the footer
 * buttons — moves the selected segment, `c` restores the built-in default order
 * (an empty whitelist), and every mutation persists through the host seam. When
 * another layer pins the order, the same list is shown read-only with the reason.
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
  /** Category tabs: owns the active group, tab/arrow navigation, and the chip
   *  strip; the rows under it stay this component's own (they need pointer
   *  regions the body-less LineBuilders cannot publish). */
  private readonly tabs: Tabs;
  private selectedId: string;
  private scrollTop = 0;
  /** Armed by `c`/"restore defaults" until the user confirms or cancels; every
   *  other key and pointer action is inert while this is true, since the
   *  write it guards overwrites the saved order with no way back. */
  private confirmingRestore = false;

  constructor(options: StatuslineOrderEditorOptions) {
    super();
    this.profile = options.profile;
    this.modelName = options.modelName;
    this.order = options.order;
    this.setOrder = options.setOrder;
    this.done = options.done;
    this.settings = options.settings;
    this.pinnedBy = options.pinnedBy;
    // Panes carry only labels; the active group's rows are rendered below the
    // strip so they keep pointer regions. Every group is valid, so the chips
    // all show the check mark.
    this.tabs = new Tabs(
      statuslineSegmentGroups().map(
        (group): TabPane => ({ label: group.label, valid: true, body: () => [] }),
      ),
      // The submenu renders its own legend lines; only the chip strip is used.
      { theme, legend: "", showLegend: false },
    );
    this.selectedId = firstSegmentId(this.rows());
  }

  handleInput(data: string): void {
    const keybindings = getKeybindings();
    // Armed confirmation intercepts every key: nothing else may run while a
    // destructive, unrecoverable write is one keystroke away.
    if (this.confirmingRestore) {
      if (keybindings.matches(data, "tui.select.confirm") || data === "\n") {
        this.commitClearOrder();
        return;
      }
      if (keybindings.matches(data, "tui.select.cancel")) {
        this.cancelClearOrder();
        return;
      }
      return;
    }
    // Category tabs own tab/arrow navigation while the grouped view is up; any
    // other key falls through to the row handling below.
    if (this.view === "category") {
      const signal = this.tabs.handleInput(data);
      if (signal === "cancel") {
        this.close();
        return;
      }
      if (signal === "moved") {
        this.ensureGroupSelection();
        return;
      }
    }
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
      this.requestClearOrder();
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
    if (this.view === "category") {
      // The tab strip (Tabs' first line) heads the grouped view; the active
      // group's rows are rendered by this method so they can publish pointer
      // regions, which Tabs' LineBuilder bodies cannot.
      lines.push(this.tabs.render(width)[0] ?? "");
      lines.push("");
    }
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
      const displayName = statuslineSegmentDisplayName(id);
      const nameText = selected
        ? theme.bold(theme.fg("text", displayName))
        : theme.fg("text", displayName);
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

  /** The two lines under the title: the key legend, a restore-defaults
   *  confirmation, or — when the order is pinned elsewhere — why nothing here
   *  can be changed. */
  private headerLines(width: number): readonly string[] {
    if (this.confirmingRestore) {
      return [
        theme.bold(theme.fg("warning", truncateToWidth(this.restoreConfirmNotice(), width, "…"))),
        theme.fg("muted", truncateToWidth(RESTORE_CONFIRM_LEGEND, width, "")),
      ];
    }
    if (this.pinnedBy === undefined) {
      return legendFor(width, this.view === "category").map((line) =>
        theme.fg("muted", truncateToWidth(line, width, "")),
      );
    }
    return [
      theme.fg("warning", truncateToWidth(this.lockNotice(), width, "…")),
      theme.fg(
        "muted",
        truncateToWidth(this.view === "category" ? LOCKED_LEGEND_TABBED : LOCKED_LEGEND, width, ""),
      ),
    ];
  }

  /** Why the editor refuses to write, naming the file that wins instead. */
  private lockNotice(): string {
    return `read-only · this project pins statusline.order in ${this.pinnedBy ?? ""}`;
  }

  /** Warns that the write is immediate and has no backup to fall back on —
   *  every other mutation in this editor persists instantly too, but this one
   *  discards the whole customized order in a single step. */
  private restoreConfirmNotice(): string {
    return "restore the built-in default order? this overwrites your saved order and cannot be undone";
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
    const candidates: readonly EditorAction[] = this.confirmingRestore
      ? [
          {
            id: "statusline-defaults-confirm",
            text: "confirm restore",
            run: () => this.commitClearOrder(),
          },
          { id: "statusline-defaults-cancel", text: "cancel", run: () => this.cancelClearOrder() },
        ]
      : this.pinnedBy !== undefined
        ? [viewAction]
        : [
            { id: "statusline-move-up", text: "↑ move up", run: () => this.move(-1) },
            { id: "statusline-move-down", text: "↓ move down", run: () => this.move(1) },
            viewAction,
            {
              id: "statusline-defaults",
              text: "restore defaults",
              run: () => this.requestClearOrder(),
            },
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
      position === -1 ? "hidden" : `position ${position + 1}/${STATUSLINE_SEGMENT_IDS.length}`;
    const view = `${this.view} view`;
    const name = statuslineSegmentDisplayName(this.selectedId);
    return this.pinnedBy === undefined
      ? `${name} · ${place} · ${view}`
      : `${name} · ${place} · ${view} · read-only`;
  }

  /** Rows for the active view; every segment appears exactly once in both. In
   *  category view these are just the active tab's group — the strip carries
   *  the group names. */
  private rows(): readonly EditorRow[] {
    return this.view === "category"
      ? categoryRows(this.tabs.activeIndex)
      : orderRows(this.effective());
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
      theme.fg("dim", `preview · ${count}/${STATUSLINE_SEGMENT_IDS.length} shown · sample values`),
      ...rendered,
    ];
  }

  private persist(next: readonly string[]): void {
    this.order = next;
    this.setOrder([...next]);
  }

  private toggle(): void {
    if (this.pinnedBy !== undefined || this.confirmingRestore) return;
    // Capture where the cursor sits before the row list is recomputed: toggling
    // a segment can move it into a different group (order view splits shown
    // from hidden), and re-anchoring by row index below keeps the viewport
    // where the user was looking instead of chasing the toggled id.
    const anchor = this.rows().findIndex(
      (row) => row.kind === "segment" && row.id === this.selectedId,
    );
    const next = toggleStatuslineSegment(this.effective(), this.selectedId);
    // Hiding the last segment must leave the statusline empty. A bare [] reads
    // back as "use the built-in default", which would turn every segment on.
    this.persist(next.length === 0 ? [STATUSLINE_ORDER_NONE] : next);
    this.reanchorSelection(anchor);
  }

  /** After a row list is recomputed, put the cursor on whatever now occupies
   *  the row the selected segment used to sit at — rather than following that
   *  segment to wherever it landed, which is what yanked the viewport when
   *  toggling a segment relocated it from the shown group to the hidden one
   *  (or back). Falls back to the nearest row above when the list shrank past
   *  the anchor. */
  private reanchorSelection(anchor: number): void {
    if (anchor === -1) return;
    const rows = this.rows();
    for (let index = anchor; index < rows.length; index += 1) {
      const row = rows[index];
      if (row?.kind === "segment") {
        this.selectedId = row.id;
        return;
      }
    }
    for (let index = anchor - 1; index >= 0; index -= 1) {
      const row = rows[index];
      if (row?.kind === "segment") {
        this.selectedId = row.id;
        return;
      }
    }
  }

  /** Move the selection one slot in the persisted order. A hidden segment has
   *  no slot, and an edge move is a no-op, so neither writes. */
  private move(delta: -1 | 1): void {
    if (this.pinnedBy !== undefined || this.confirmingRestore) return;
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

  /** Arm the restore-defaults confirmation. A no-op order (already default)
   *  or a pinned layer never arms it — there would be nothing to confirm. */
  private requestClearOrder(): void {
    if (this.pinnedBy !== undefined || this.order.length === 0) return;
    this.confirmingRestore = true;
  }

  /** The actual, unrecoverable write, reached only through the confirm step. */
  private commitClearOrder(): void {
    this.confirmingRestore = false;
    if (this.pinnedBy !== undefined || this.order.length === 0) return;
    this.persist([]);
  }

  private cancelClearOrder(): void {
    this.confirmingRestore = false;
  }

  private toggleView(): void {
    if (this.confirmingRestore) return;
    this.setView(this.view === "category" ? "order" : "category");
  }

  private setView(view: EditorView): void {
    this.view = view;
    this.scrollTop = 0;
    if (view === "category") {
      // Land the tab on whichever group holds the cursor, so a segment picked
      // in the order view is visible the moment the grouped view opens.
      const index = statuslineSegmentGroups().findIndex((group) =>
        group.ids.includes(this.selectedId),
      );
      this.tabs.setActive(index === -1 ? 0 : index);
      this.ensureGroupSelection();
    }
  }

  /** After a tab switch, keep the cursor in the now-active group: the same
   *  segment when the group still lists it, else that group's first one. */
  private ensureGroupSelection(): void {
    const group = statuslineSegmentGroups()[this.tabs.activeIndex];
    if (group === undefined) return;
    if (!group.ids.includes(this.selectedId)) {
      this.selectedId = group.ids[0] ?? "";
    }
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
        // Mirrors escape: dismissing while a restore is armed cancels the
        // confirmation rather than closing the whole editor out from under it.
        if (this.confirmingRestore) this.cancelClearOrder();
        else this.close();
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

/** The widest legend that fits whole; the shortest when none does. The tab
 *  hint rides the first line only when the category view is up. */
function legendFor(width: number, tabbed: boolean): readonly [string, string] {
  const candidates = LEGENDS.map(
    ([line, rest]) => [tabbed ? `${line}${TAB_HINT}` : line, rest] as const,
  );
  const fits = candidates.find((legend) => legend.every((line) => visibleWidth(line) <= width));
  return fits ?? LEGENDS[LEGENDS.length - 1] ?? ["", ""];
}

/** Category view: the active tab's group as plain segment rows; the tab strip
 *  (not a heading row) carries the group names. */
function categoryRows(activeIndex: number): readonly EditorRow[] {
  const group = statuslineSegmentGroups()[activeIndex];
  if (group === undefined) return [];
  return group.ids.map((id) => ({ kind: "segment", id }) as const);
}

/** Order view: the shown segments in display order, then the hidden ones. */
function orderRows(effective: readonly string[]): readonly EditorRow[] {
  const hidden = STATUSLINE_SEGMENT_IDS.filter((id) => !effective.includes(id));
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
  return STATUSLINE_SEGMENT_IDS[0] ?? "";
}
