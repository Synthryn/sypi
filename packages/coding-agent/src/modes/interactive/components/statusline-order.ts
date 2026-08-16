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
  statuslinePresetOrder,
  statuslinePresets,
  STATUSLINE_SEGMENT_IDS,
  STATUSLINE_ORDER_NONE,
  STATUSLINE_SEGMENT_LABELS,
  type StatuslinePresetId,
  toggleStatuslineSegment,
} from "../../../core/tui/statusline/statusline-order.ts";
import { paint, renderHud } from "../../../core/tui/statusline/controller.ts";
import { Tabs, type TabPane } from "../../../core/tui/tabs.ts";
import type { StatuslineSettings } from "../../../core/tui/statusline/statusline-state.ts";
import { previewHudState } from "./statusline-order-preview.ts";
import { renderStatuslineOrderActions } from "./statusline-order-actions.ts";
import {
  firstSegmentId,
  legendFor,
  LOCKED_LEGEND,
  LOCKED_LEGEND_TABBED,
  MAX_VISIBLE,
  RESTORE_CONFIRM_LEGEND,
  type EditorRow,
} from "./statusline-order-rows.ts";
import { theme } from "../theme/theme.ts";
import {
  insetLines,
  MAX_EDITOR_WIDTH,
  PREVIEW_HUD_STYLE,
  SHIFT_DOWN_SEQUENCE,
  SHIFT_UP_SEQUENCE,
  statuslinePanelRowBudget,
  statuslineRows,
  statuslineSelectedDetailLines,
  type StatuslineOrderEditorOptions,
  statuslineOrderSummary,
  type EditorView,
} from "./statusline-order-support.ts";

export {
  statuslineOrderSummary,
  type StatuslineOrderEditorOptions,
} from "./statusline-order-support.ts";

/**
 * Statusline segment editor. The 21 configurable ids are grouped into tabs by
 * category (what the segment reports) so a segment can be found by where it
 * belongs, or by display order (`v`) so a reorder visibly moves its row.
 * Space/click toggles membership, shift+↑/↓ — or `[`/`]`, or the footer buttons
 * — moves the selected segment, `c` restores the built-in default order (an
 * empty whitelist), and `a`/the apply button saves the previewed changes.
 * Escape cancels the editing session. When another layer pins the order, the
 * same list is shown read-only with the reason.
 */
export class StatuslineOrderSubmenu extends Container {
  private readonly profile: string;
  private readonly modelName: string | undefined;
  private readonly setOrder: (order: readonly string[]) => void;
  private readonly done: (selectedValue?: string) => void;
  private readonly settings: () => StatuslineSettings;
  private readonly pinnedBy: string | undefined;
  private order: readonly string[];
  private savedOrder: readonly string[];
  // Categories are the stable editing surface; the ordered checklist remains
  // available behind `v` without making order management the default task.
  private view: EditorView = "category";
  /** Category tabs: owns the active group, tab/arrow navigation, and the chip
   *  strip; the rows under it stay this component's own (they need pointer
   *  regions the body-less LineBuilders cannot publish). */
  private readonly tabs: Tabs;
  private selectedId: string;
  private scrollTop = 0;
  /** Narrow terminals trim preview/detail chrome; the selected view remains stable. */
  private compact = false;
  /** Armed by `c`/"restore defaults" until the user confirms or cancels; every
   *  other key and pointer action is inert while this is true, since the
   *  preview would otherwise change underneath the confirmation. */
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
    this.savedOrder = [...options.order];
    // Panes carry only labels; the active group's rows are rendered below the
    // strip so they keep pointer regions. Every group is valid, so the chips
    // all show the check mark.
    this.tabs = new Tabs(
      statuslineSegmentGroups().map(
        (group): TabPane => ({ label: group.label, valid: true, body: () => [] }),
      ),
      // The submenu renders its own legend lines; only the chip strip is used.
      {
        theme,
        legend: "",
        showLegend: false,
        pointerPrefix: "statusline-category",
        onActiveChange: () => this.ensureGroupSelection(),
        onCancel: () => {
          if (this.confirmingRestore) this.cancelClearOrder();
          else this.cancel();
        },
      },
    );
    this.selectedId = firstSegmentId(
      statuslineRows(this.view, this.tabs.activeIndex, effectiveStatuslineOrder(this.order)),
    );
  }
  handleInput(data: string): void {
    const keybindings = getKeybindings();
    // Armed confirmation intercepts every key so the pending preview cannot
    // change underneath the confirmation.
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
    // Shifted arrows are reorder commands, not tab navigation. Handle them
    // before the category strip sees the arrow and consumes it as focus.
    if (matchesKey(data, "shift+up") || data === SHIFT_UP_SEQUENCE || data === "[") {
      this.move(-1);
      return;
    }
    if (matchesKey(data, "shift+down") || data === SHIFT_DOWN_SEQUENCE || data === "]") {
      this.move(1);
      return;
    }
    // Category tabs own tab/arrow navigation while the grouped view is up; any
    // other key falls through to the row handling below.
    if (this.view === "category") {
      const signal = this.tabs.handleInput(data);
      if (signal === "cancel") {
        this.cancel();
        return;
      }
      if (signal === "moved") {
        this.ensureGroupSelection();
        return;
      }
    }
    if (keybindings.matches(data, "tui.select.cancel")) {
      this.cancel();
      return;
    }
    if (data === "1" || data === "2" || data === "3") {
      const preset = statuslinePresets()[Number(data) - 1];
      if (preset !== undefined) this.applyPreset(preset.id);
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
    if (data === "a" || data === "A") {
      this.apply();
      return;
    }
    if (data === " ") {
      this.toggle();
      return;
    }
    if (keybindings.matches(data, "tui.select.confirm") || data === "\n") {
      this.apply();
    }
  }
  override render(width: number, context?: RenderContext): string[] {
    const panelWidth = Math.max(1, Math.min(width, MAX_EDITOR_WIDTH));
    const inset = Math.max(0, Math.floor((width - panelWidth) / 2));
    return insetLines(this.renderPanel(panelWidth, context?.offset(0, inset)), inset);
  }

  private renderPanel(width: number, context?: RenderContext): string[] {
    const panelRows = statuslinePanelRowBudget();
    const compact = panelRows < 24;
    const minimal = panelRows < 16;
    this.compact = compact;
    const displayView = this.view;
    const tabbed = displayView === "category";
    const header = this.headerLines(width, tabbed);
    const lines = [
      theme.bold(theme.fg("accent", truncateToWidth(`statusline · ${this.profile}`, width, ""))),
      ...(minimal ? [header[1] ?? header[0] ?? ""] : header),
      ...(minimal ? [] : ["", ...this.previewLines(width).slice(0, compact ? 1 : 4), ""]),
    ];
    if (!minimal) {
      lines.push(theme.fg("muted", "quick layouts"));
      lines.push(this.presetLine(width, lines.length, context));
      lines.push("");
    }
    if (tabbed) {
      // The tab strip (Tabs' first line) heads the grouped view; the active
      // group's rows are rendered by this method so they can publish pointer
      // regions, which Tabs' LineBuilder bodies cannot.
      lines.push(this.tabs.render(width, context?.offset(lines.length, 0))[0] ?? "");
      if (!minimal) lines.push("");
    }
    if (!minimal) lines.push(theme.fg("muted", `segments · ${displayView} view`));
    const effective = effectiveStatuslineOrder(this.order);
    const rows = statuslineRows(this.view, this.tabs.activeIndex, effective);
    const detailLines = minimal
      ? []
      : statuslineSelectedDetailLines(
          width,
          this.selectedId,
          effective,
          this.view,
          this.pinnedBy,
        ).slice(0, compact ? 1 : 2);
    const actionLineCount = this.renderActions(width, 0).length;
    const maxVisible = Math.max(
      1,
      Math.min(MAX_VISIBLE, panelRows - lines.length - 1 - detailLines.length - actionLineCount),
    );
    this.clampScroll(rows, maxVisible);
    const end = Math.min(this.scrollTop + maxVisible, rows.length);
    for (let index = this.scrollTop; index < end; index += 1) {
      const row = rows[index];
      if (row === undefined) continue;
      if (row.kind === "header") {
        lines.push(truncateToWidth(theme.fg("muted", `  ${row.label}`), width, ""));
        continue;
      }
      const id = row.id;
      const selected = id === this.selectedId;
      const enabled = effective.includes(id);
      const cursor = selected ? theme.fg("accent", "→") : theme.fg("dim", " ");
      const displayName = statuslineSegmentDisplayName(id);
      const nameText = selected
        ? theme.bold(theme.fg("text", displayName))
        : theme.fg("text", displayName);
      const marker = enabled ? "on" : "off";
      const markerText = theme.fg(enabled ? "success" : "dim", marker);
      if (tabbed) {
        const description = STATUSLINE_SEGMENT_LABELS[id] ?? "";
        lines.push(
          truncateToWidth(
            `${cursor} ${markerText} ${nameText} ${theme.fg("muted", `· ${description}`)}`,
            width,
            "",
          ),
        );
      } else {
        const position = enabled ? String(effective.indexOf(id) + 1).padStart(2, "0") : "--";
        const positionText = theme.fg(enabled ? "muted" : "dim", position);
        const rowLead = `${cursor} ${positionText} ${nameText}`;
        const gap = " ".repeat(Math.max(2, width - visibleWidth(rowLead) - visibleWidth(marker)));
        lines.push(truncateToWidth(`${rowLead}${gap}${markerText}`, width, ""));
      }
      context?.publish({
        id: `statusline-item-${id}`,
        column: 0,
        row: lines.length - 1,
        width: Math.max(1, width),
        height: 1,
        activateOnRelease: true,
        handlePointer: (intent) => this.handlePointerIntent(id, intent),
      });
    }
    lines.push("");
    lines.push(...detailLines);
    lines.push(...this.renderActions(width, lines.length, context));
    return lines;
  }

  private renderActions(width: number, row: number, context?: RenderContext): readonly string[] {
    return renderStatuslineOrderActions({
      width,
      row,
      context,
      view: this.view,
      showView: true,
      confirmingRestore: this.confirmingRestore,
      pinned: this.pinnedBy !== undefined,
      onToggleView: () => this.toggleView(),
      onCommitRestore: () => this.commitClearOrder(),
      onCancelRestore: () => this.cancelClearOrder(),
      onClose: () => this.cancel(),
      onMoveUp: () => this.move(-1),
      onMoveDown: () => this.move(1),
      onRestoreDefaults: () => this.requestClearOrder(),
      onApply: () => this.apply(),
      onCancel: () => this.cancel(),
    });
  }

  /** The two lines under the title: the key legend, a restore-defaults
   *  confirmation, or — when the order is pinned elsewhere — why nothing here
   *  can be changed. */
  private headerLines(width: number, tabbed: boolean): readonly string[] {
    if (this.confirmingRestore) {
      return [
        theme.bold(theme.fg("warning", truncateToWidth(this.restoreConfirmNotice(), width, "…"))),
        theme.fg("muted", truncateToWidth(RESTORE_CONFIRM_LEGEND, width, "")),
      ];
    }
    if (this.pinnedBy === undefined) {
      return legendFor(width, tabbed, true).map((line) =>
        theme.fg("muted", truncateToWidth(line, width, "")),
      );
    }
    return [
      theme.fg("warning", truncateToWidth(this.lockNotice(), width, "…")),
      theme.fg("muted", truncateToWidth(tabbed ? LOCKED_LEGEND_TABBED : LOCKED_LEGEND, width, "")),
    ];
  }

  /** Why the editor refuses to write, naming the file that wins instead. */
  private lockNotice(): string {
    return `read-only · this project pins statusline.order in ${this.pinnedBy ?? ""}`;
  }

  /** Explains that restoring defaults changes the local preview before apply. */
  private restoreConfirmNotice(): string {
    return "restore the built-in default order in this editor? apply to save it";
  }

  private previewLines(width: number): string[] {
    const now = Date.now();
    const state = previewHudState(
      this.profile,
      this.modelName,
      this.settings(),
      effectiveStatuslineOrder(this.order),
      now,
    );
    const rendered = paint(renderHud(state, now, width), PREVIEW_HUD_STYLE).slice(0, 3);
    const count = effectiveStatuslineOrder(this.order).length;
    return [
      theme.fg("dim", `preview · ${count}/${STATUSLINE_SEGMENT_IDS.length} shown · sample values`),
      ...rendered,
    ];
  }

  private presetLine(width: number, row: number, context?: RenderContext): string {
    const presets = statuslinePresets();
    let line = "  ";
    let column = 2;
    for (const [index, preset] of presets.entries()) {
      const label = `${index + 1} ${preset.label}`;
      const start = column;
      const colored = theme.fg(this.orderMatches(preset.id) ? "success" : "text", label);
      const labelWidth = visibleWidth(label);
      if (this.pinnedBy === undefined) {
        context?.publish({
          id: `statusline-preset-${preset.id}`,
          column: start,
          row,
          width: labelWidth,
          height: 1,
          clickOnly: true,
          handlePointer: (intent) => {
            if (intent.kind === "activate") this.applyPreset(preset.id);
          },
        });
      }
      line += `${index === 0 ? "" : "    "}${colored}`;
      column += labelWidth + (index === presets.length - 1 ? 0 : 4);
    }
    return truncateToWidth(line, width, "");
  }

  private orderMatches(preset: StatuslinePresetId): boolean {
    const expected = statuslinePresetOrder(preset);
    return (
      expected.length === effectiveStatuslineOrder(this.order).length &&
      expected.every((id, index) => id === effectiveStatuslineOrder(this.order)[index])
    );
  }

  private applyPreset(preset: StatuslinePresetId): void {
    if (this.pinnedBy !== undefined || this.confirmingRestore) return;
    this.order = [...statuslinePresetOrder(preset)];
    this.selectedId = firstSegmentId(
      statuslineRows(this.view, this.tabs.activeIndex, effectiveStatuslineOrder(this.order)),
    );
    this.scrollTop = 0;
  }

  private toggle(): void {
    if (this.pinnedBy !== undefined || this.confirmingRestore) return;
    // Capture where the cursor sits before the row list is recomputed: toggling
    // a segment can move it into a different group (order view splits shown
    // from hidden), and re-anchoring by row index below keeps the viewport
    // where the user was looking instead of chasing the toggled id.
    const anchor = statuslineRows(
      this.view,
      this.tabs.activeIndex,
      effectiveStatuslineOrder(this.order),
    ).findIndex((row) => row.kind === "segment" && row.id === this.selectedId);
    const next = toggleStatuslineSegment(effectiveStatuslineOrder(this.order), this.selectedId);
    // Hiding the last segment must leave the statusline empty. A bare [] reads
    // back as "use the built-in default", which would turn every segment on.
    this.order = [...(next.length === 0 ? [STATUSLINE_ORDER_NONE] : next)];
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
    const rows = statuslineRows(
      this.view,
      this.tabs.activeIndex,
      effectiveStatuslineOrder(this.order),
    );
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

  /** Move the selection one slot in the pending order. A hidden segment has
   *  no slot, and an edge move is a no-op. */
  private move(delta: -1 | 1): void {
    if (this.pinnedBy !== undefined || this.confirmingRestore) return;
    const current = effectiveStatuslineOrder(this.order);
    if (!current.includes(this.selectedId)) return;
    const next = moveStatuslineSegment(current, this.selectedId, delta);
    if (next.length === current.length && next.every((id, index) => id === current[index])) return;
    // A category is a good finder but a poor reorder surface: its rows are
    // fixed by meaning, so a move otherwise changes only a number. Switch to
    // the live order view as soon as the user reorders so the result is
    // immediately visible and the selected segment remains in context.
    if (this.view === "category") this.setView("order");
    this.order = [...next];
  }

  /** Arm the restore-defaults confirmation. A no-op order (already default)
   *  or a pinned layer never arms it — there would be nothing to confirm. */
  private requestClearOrder(): void {
    if (this.pinnedBy !== undefined || this.order.length === 0) return;
    this.confirmingRestore = true;
  }

  /** Stage the built-in order after the explicit restore confirmation. */
  private commitClearOrder(): void {
    this.confirmingRestore = false;
    if (this.pinnedBy !== undefined || this.order.length === 0) return;
    this.order = [];
  }

  private cancelClearOrder(): void {
    this.confirmingRestore = false;
  }

  private apply(): void {
    if (this.confirmingRestore) return;
    if (this.pinnedBy !== undefined) {
      this.done(statuslineOrderSummary(this.savedOrder));
      return;
    }
    if (!this.sameOrder(this.savedOrder, this.order)) {
      this.setOrder([...this.order]);
      this.savedOrder = [...this.order];
    }
    this.done(statuslineOrderSummary(this.savedOrder));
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

  private moveSelection(delta: -1 | 1, wrap = true): void {
    const ids = statuslineRows(
      this.view,
      this.tabs.activeIndex,
      effectiveStatuslineOrder(this.order),
    ).flatMap((row) => (row.kind === "segment" ? [row.id] : []));
    if (ids.length === 0) return;
    const current = ids.indexOf(this.selectedId);
    if (current === -1) {
      this.selectedId = ids[0] ?? this.selectedId;
      return;
    }
    const next = wrap
      ? (current + delta + ids.length) % ids.length
      : Math.max(0, Math.min(current + delta, ids.length - 1));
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
        else this.cancel();
        return;
      case "scroll":
        this.moveSelection(intent.delta, false);
        return;
    }
  }

  /** Keep the selected row inside the window, showing its heading when the row
   *  sits directly under one. */
  private clampScroll(rows: readonly EditorRow[], maxVisible: number): void {
    const index = rows.findIndex((row) => row.kind === "segment" && row.id === this.selectedId);
    if (index === -1) return;
    const anchor = rows[index - 1]?.kind === "header" ? index - 1 : index;
    if (anchor < this.scrollTop) this.scrollTop = anchor;
    if (index >= this.scrollTop + maxVisible) this.scrollTop = index - maxVisible + 1;
    this.scrollTop = Math.max(0, Math.min(this.scrollTop, Math.max(0, rows.length - maxVisible)));
  }

  private sameOrder(left: readonly string[], right: readonly string[]): boolean {
    return left.length === right.length && left.every((id, index) => id === right[index]);
  }

  /** Discard the preview and report the saved order so the settings row stays stable. */
  private cancel(): void {
    this.confirmingRestore = false;
    this.order = [...this.savedOrder];
    this.done(statuslineOrderSummary(this.savedOrder));
  }
}
