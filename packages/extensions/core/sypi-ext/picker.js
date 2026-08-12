/** /extensions scan board with grouped state, selected details, and inline install progress. */
import { fillMeter, keyValue, span } from "@synthryn/sypi-coding-agent/extension-api";
import { getKeybindings, truncateToWidth, visibleWidth } from "@synthryn/sypi-tui";
import { searchIndex } from "./catalog.js";
import {
  authorText,
  comparePickerRows,
  HEADER_ROWS,
  INSTALL_TICK_MS,
  installStatusLine,
  installConfirmLines,
  installSourceForRow,
  isPresentRow,
  isSearchCharacter,
  keyHint,
  legendSegments,
  licenseText,
  measureTokenFacts,
  pickerHeader,
  pickerViewportRows,
  presentGroup,
  removalDisclosure,
  requirementDisclosure,
  rowAction,
  SQ,
  toolWireTokens,
  trustDisclosure,
  trustLine,
  wrapLegend,
} from "./picker-support.js";
import { renderPickerInfo } from "./picker-details.js";
import { renderPickerSurface } from "./picker-layout.js";
export {
  authorText,
  licenseText,
  measureTokenFacts,
  requirementDisclosure,
  toolWireTokens,
  trustDisclosure,
  trustLine,
};
/** Browse/confirm/install state machine; esc walks back a step at a time. */
export class ExtensionPicker {
  /** All rows in stable scan order; `items` is the search-filtered view. */
  rows;
  items = [];
  selected = 0;
  tokenFacts;
  fg;
  requestRender;
  done;
  performInstall;
  performRemove;
  catalogNote;
  now;
  mode = "browse";
  confirmKind = "install";
  selectedName;
  searchQuery = "";
  detailFocused = false;
  detailScrollTop = 0;
  pointerSelectionReady = false;
  confirmAction = 0;
  installStage = "check";
  installStartedAt = 0;
  ticker;
  selectedNames = new Set();
  installQueue = [];
  installIndex = 0;
  installResults = [];
  inputLayer = {
    pointerPolicy: "full",
    handleInput: (event) => {
      if (event.type === "key") this.handleInput(event.data);
    },
  };
  constructor(options) {
    this.rows = [...options.rows].toSorted(comparePickerRows);
    this.tokenFacts = options.tokenFacts;
    this.fg = options.fg;
    this.requestRender = options.requestRender;
    this.done = options.done;
    this.performInstall = options.performInstall;
    this.performRemove = options.performRemove;
    this.catalogNote = options.catalogNote;
    this.now = options.now ?? Date.now;
    this.selectedName = "";
    this.rebuildList();
  }
  /** Rebuild the visible rows for the current search query, in stable group order. */
  rebuildList() {
    const previousName = this.selectedName;
    const query = this.searchQuery.trim();
    const entries = searchIndex(
      { version: 2, extensions: this.rows.map((row) => row.entry) },
      query,
    );
    const matches = new Set(entries.map((entry) => entry.name));
    this.items = this.rows.filter((row) => matches.has(row.entry.name));
    const preservedIndex = this.items.findIndex((row) => row.entry.name === previousName);
    this.selected = preservedIndex >= 0 ? preservedIndex : 0;
    this.selectedName = this.items[this.selected]?.entry.name ?? "";
    this.detailScrollTop = 0;
  }
  selectedRow() {
    return this.rows.find((row) => row.entry.name === this.selectedName);
  }
  /** Move the cursor one row, wrapping at the ends like the rest of the surface. */
  moveSelection(delta) {
    if (this.items.length === 0) return;
    const last = this.items.length - 1;
    const next = this.selected + delta;
    this.selected = next < 0 ? last : next > last ? 0 : next;
    this.selectedName = this.items[this.selected]?.entry.name ?? "";
    this.detailScrollTop = 0;
  }
  selectItem(index) {
    const clamped = Math.max(0, Math.min(index, this.items.length - 1));
    if (clamped === this.selected) return;
    this.selected = clamped;
    this.selectedName = this.items[clamped]?.entry.name ?? "";
    this.detailScrollTop = 0;
  }
  activateSelected() {
    const row = this.items[this.selected];
    if (row !== undefined) this.beginAction(row);
  }
  toggleSelected() {
    const row = this.items[this.selected];
    if (row === undefined || rowAction(row) !== "install") return;
    if (this.selectedNames.has(row.entry.name)) this.selectedNames.delete(row.entry.name);
    else this.selectedNames.add(row.entry.name);
    this.requestRender();
  }
  beginBatchInstall() {
    const targets = this.rows
      .filter((row) => this.selectedNames.has(row.entry.name) && rowAction(row) === "install")
      .map((row) => ({
        row,
        source: installSourceForRow(row, "npm") ?? row.source,
      }));
    if (targets.length === 0) return;
    this.selectedNames.clear();
    this.startInstallQueue(targets);
  }
  /**
   * Open the confirm step for whichever way this row goes. Removal confirms
   * on the same surface as installation: one enter is not a mandate to drop
   * an extension the user still relies on. A core row acts on nothing.
   */
  beginAction(row) {
    const action = rowAction(row);
    if (action === "none") return;
    this.confirmKind = action;
    this.mode = "confirm";
    this.detailFocused = false;
    this.confirmAction = 0;
  }
  completeRemove(row) {
    const result = this.performRemove(row);
    this.done({ source: row.source, message: result.message, ok: result.ok });
  }
  startInstall(row, source) {
    this.selectedNames.delete(row.entry.name);
    this.startInstallQueue([{ row: source === row.source ? row : { ...row, source }, source }]);
  }
  startInstallQueue(targets) {
    const first = targets[0];
    if (first === undefined) return;
    this.installQueue = targets;
    this.installIndex = 0;
    this.installResults = [];
    this.selectedName = first.row.entry.name;
    const visibleIndex = this.items.findIndex((row) => row.entry.name === this.selectedName);
    if (visibleIndex >= 0) this.selected = visibleIndex;
    this.mode = "installing";
    this.installStage = "check";
    this.installStartedAt = this.now();
    this.ticker = setInterval(() => this.requestRender(), INSTALL_TICK_MS);
    this.ticker.unref?.();
    void this.runInstallQueue();
  }
  async runInstallQueue() {
    while (this.installIndex < this.installQueue.length) {
      const target = this.installQueue[this.installIndex];
      if (target === undefined) break;
      this.selectedName = target.row.entry.name;
      const visibleIndex = this.items.findIndex((row) => row.entry.name === this.selectedName);
      if (visibleIndex >= 0) this.selected = visibleIndex;
      this.installStage = "check";
      this.installStartedAt = this.now();
      this.requestRender();
      let result;
      try {
        result = await this.performInstall(target.row, (stage) => {
          this.installStage = stage;
          this.requestRender();
        });
      } catch (error) {
        result = {
          message: `ext install failed for ${target.source}: ${error instanceof Error ? error.message : String(error)}`,
          ok: false,
        };
      }
      this.installResults.push({
        name: target.row.entry.name,
        source: target.source,
        message: result.message,
        ok: result.ok,
      });
      this.installIndex += 1;
    }
    this.stopTicker();
    this.mode = "result";
    this.requestRender();
  }
  showInstallResult(result) {
    this.stopTicker();
    this.installQueue = [];
    this.installIndex = 0;
    this.installResults = [result];
    this.mode = "result";
    this.requestRender();
  }
  stopTicker() {
    if (this.ticker !== undefined) clearInterval(this.ticker);
    this.ticker = undefined;
  }
  handleInput(data) {
    // Bare "q" closes the board from an empty search; with a search active it
    // is an ordinary search character.
    const key = data === "q" && this.searchQuery === "" ? "\u001b" : data;
    switch (this.mode) {
      case "installing":
        return;
      case "result":
        this.handleResultKey(key);
        return;
      case "confirm":
        this.handleConfirmKey(key);
        return;
      case "browse":
        this.handleBrowseKey(key);
        return;
    }
  }
  handleResultKey(key) {
    const kb = getKeybindings();
    if (kb.matches(key, "tui.select.confirm") || kb.matches(key, "tui.select.cancel")) {
      this.done(this.installResult());
    }
  }
  handleConfirmKey(key) {
    const kb = getKeybindings();
    if (key === "\t" || key === "\u001b[Z" || kb.matches(key, "tui.select.cancel")) {
      this.mode = "browse";
      return;
    }
    const optionCount = this.confirmKind === "install" ? 3 : 2;
    if (kb.matches(key, "tui.select.up") || kb.matches(key, "tui.select.down")) {
      const delta = kb.matches(key, "tui.select.up") ? -1 : 1;
      const next = (this.confirmAction + delta + optionCount) % optionCount;
      this.confirmAction = next;
      this.requestRender();
      return;
    }
    if (kb.matches(key, "tui.select.confirm")) {
      const row = this.selectedRow();
      if (row === undefined) return;
      if (this.confirmAction === (this.confirmKind === "install" ? 2 : 1)) {
        this.mode = "browse";
        this.requestRender();
        return;
      }
      if (this.confirmKind === "remove") this.completeRemove(row);
      else {
        const method = this.confirmAction === 1 ? "git" : "npm";
        const source = installSourceForRow(row, method);
        if (source === undefined) {
          this.showInstallResult({
            name: row.entry.name,
            source: row.source,
            message: `ext cannot install ${row.entry.name} - catalog has no ${method}: source`,
            ok: false,
          });
          return;
        }
        this.startInstall(row, source);
      }
    }
  }
  handleBrowseKey(key) {
    const kb = getKeybindings();
    if (key === "\t" || key === "\u001b[Z") {
      this.detailFocused = !this.detailFocused;
      this.requestRender();
      return;
    }
    if (this.detailFocused) {
      if (kb.matches(key, "tui.select.cancel")) {
        this.detailFocused = false;
        this.detailScrollTop = 0;
        this.requestRender();
        return;
      }
      if (kb.matches(key, "tui.select.up")) {
        this.detailScrollTop = Math.max(0, this.detailScrollTop - 1);
        this.requestRender();
        return;
      }
      if (kb.matches(key, "tui.select.down")) {
        this.detailScrollTop += 1;
        this.requestRender();
        return;
      }
      return;
    }
    if (kb.matches(key, "tui.select.cancel")) {
      if (this.searchQuery !== "") {
        this.searchQuery = "";
        this.rebuildList();
        this.requestRender();
        return;
      }
      this.done(undefined);
      return;
    }
    if (key === "\b" || key === "\u007f") {
      if (this.searchQuery !== "") {
        this.searchQuery = this.searchQuery.slice(0, -1);
        this.rebuildList();
        this.requestRender();
      }
      return;
    }
    if (key === " ") {
      this.toggleSelected();
      return;
    }
    if (this.searchQuery === "" && key === "i") {
      this.beginBatchInstall();
      return;
    }
    if (isSearchCharacter(key)) {
      this.searchQuery += key;
      this.rebuildList();
      this.requestRender();
      return;
    }
    if (kb.matches(key, "tui.select.up")) {
      this.moveSelection(-1);
      this.requestRender();
      return;
    }
    if (kb.matches(key, "tui.select.down")) {
      this.moveSelection(1);
      this.requestRender();
      return;
    }
    if (kb.matches(key, "tui.select.confirm")) this.activateSelected();
  }
  invalidate() {}
  dispose() {
    this.stopTicker();
  }
  render(width, context) {
    const viewport = pickerViewportRows();
    const footer = this.footer(width);
    const header = pickerHeader(
      this.fg,
      this.searchQuery,
      this.selectedName,
      width,
      this.catalogNote,
    );
    return renderPickerSurface({
      width,
      viewport,
      headerRows: HEADER_ROWS,
      splitHeaderRows: header.length,
      header,
      footer,
      divider: SQ.h,
      fg: this.fg,
      context,
      browse: this.mode === "browse",
      renderList: (listWidth, budget, listContext) =>
        this.renderList(listWidth, budget, listContext),
      renderPane: (paneWidth, budget) => this.renderPane(paneWidth, budget),
    });
  }
  renderList(width, budget, context) {
    const count = this.items.length;
    if (count === 0) {
      return [
        this.fg(
          "muted",
          truncateToWidth(`no extensions match ${this.searchQuery.trim()}`, width, "…"),
        ),
        this.fg("muted", "esc clears"),
      ];
    }
    let maxItems = Math.max(1, budget - 1);
    let start = 0;
    for (;;) {
      start = Math.max(0, Math.min(this.selected - Math.floor(maxItems / 2), count - maxItems));
      const clipped = start > 0 || start + maxItems < count;
      if (this.estimateLines(start, maxItems) + (clipped ? 1 : 0) <= budget || maxItems === 1) {
        break;
      }
      maxItems -= 1;
    }
    const lines = [];
    let remaining = budget;
    for (let index = start; index < start + maxItems && remaining > 0; index += 1) {
      const row = this.items[index];
      if (row === undefined) continue;
      const previous = index > start ? this.items[index - 1] : undefined;
      if (
        index === start ||
        previous === undefined ||
        presentGroup(previous) !== presentGroup(row)
      ) {
        lines.push(this.fg("muted", `  ${presentGroup(row)}`));
        remaining -= 1;
      }
      lines.push(this.nameLine(row, index, width));
      remaining -= 1;
      const nameRow = lines.length - 1;
      this.publishRowRegion(context, nameRow, index, 1, width);
    }
    if (start > 0 || start + maxItems < count) {
      if (remaining > 0) lines.push(this.fg("muted", `  (${this.selected + 1}/${count})`));
    }
    return lines;
  }
  /** Lines the window needs: one per item, plus visible group headers. */
  estimateLines(start, count) {
    let lines = 0;
    for (let index = start; index < start + count; index += 1) {
      const row = this.items[index];
      if (row === undefined) continue;
      const previous = index > start ? this.items[index - 1] : undefined;
      if (
        index === start ||
        previous === undefined ||
        presentGroup(previous) !== presentGroup(row)
      ) {
        lines += 1;
      }
      lines += 1;
    }
    return lines;
  }
  /** One row's scan line: selection, title, and a right-aligned state. */
  nameLine(row, index, width) {
    const state = `[${presentGroup(row)}]`;
    const prefix = index === this.selected ? "→ " : "  ";
    const marker = this.selectedNames.has(row.entry.name) ? " *" : "";
    const nameWidth = Math.max(1, width - visibleWidth(prefix) - visibleWidth(state) - 1);
    const name = truncateToWidth(row.entry.name, Math.max(1, nameWidth - marker.length), "…");
    const gap = " ".repeat(
      Math.max(
        1,
        width - visibleWidth(prefix) - visibleWidth(name) - marker.length - visibleWidth(state),
      ),
    );
    const title = index === this.selected ? this.fg("accent", name) : this.fg("text", name);
    return `${this.fg(index === this.selected ? "accent" : "dim", prefix)}${title}${this.fg(this.selectedNames.has(row.entry.name) ? "success" : "dim", marker)}${gap}${this.fg(isPresentRow(row) ? "success" : "muted", state)}`;
  }
  publishRowRegion(context, row, index, height, width) {
    if (context === undefined) return;
    context.publish({
      id: `select-item-${index}`,
      column: 0,
      row,
      width: Math.max(1, width),
      height,
      handlePointer: (intent) => this.handlePointerIntent(index, intent),
    });
  }
  handlePointerIntent(index, intent) {
    switch (intent.kind) {
      case "hover":
        this.selectItem(index);
        this.requestRender();
        return;
      case "activate":
        if (!this.pointerSelectionReady || this.selected !== index) {
          this.selectItem(index);
          this.pointerSelectionReady = true;
          this.requestRender();
          return;
        }
        this.pointerSelectionReady = false;
        this.activateSelected();
        return;
      case "dismiss":
        this.done(undefined);
        return;
      case "scroll":
        this.moveSelection(intent.delta);
        this.requestRender();
        return;
    }
  }
  renderPane(width, budget) {
    if (this.mode === "result") return this.renderInstallResult(width);
    const row = this.selectedRow();
    if (row === undefined) return [];
    switch (this.mode) {
      case "confirm":
        return this.renderConfirm(row, width);
      case "installing":
        return this.renderInstalling(row, width);
      case "browse":
        return this.renderInfo(row, width, budget);
    }
  }
  renderInfo(row, width, budget) {
    const state = {
      detailFocused: this.detailFocused,
      detailScrollTop: this.detailScrollTop,
    };
    const lines = renderPickerInfo(row, width, budget, this.fg, this.tokenFacts, state);
    this.detailScrollTop = state.detailScrollTop;
    return lines;
  }
  renderConfirm(row, width) {
    return this.confirmKind === "remove"
      ? this.renderRemoveConfirm(row, width)
      : installConfirmLines(this.fg, row, width, this.confirmAction);
  }
  renderRemoveConfirm(row, width) {
    return [
      this.fg("accent", truncateToWidth(`remove ${row.entry.name}`, width, "")),
      "",
      ...keyValue(
        [{ label: span("dim", "removes"), value: span("dim", removalDisclosure(row.source)) }],
        this.fg,
        { gap: 2 },
      )(width),
      "",
      this.confirmLine("remove now", 0),
      this.confirmLine("cancel", 1),
    ];
  }
  renderInstalling(row, width) {
    const position =
      this.installQueue.length > 1 ? ` (${this.installIndex + 1}/${this.installQueue.length})` : "";
    const status = installStatusLine(
      this.installStage,
      this.now() - this.installStartedAt,
      width,
      fillMeter,
    );
    return [
      this.fg("accent", truncateToWidth(`installing ${row.entry.name}${position}`, width, "")),
      "",
      this.fg("text", truncateToWidth(status, width, "")),
      "",
      this.fg("dim", "install in progress - esc cannot cancel"),
    ];
  }
  renderInstallResult(width) {
    const successCount = this.installResults.filter((result) => result.ok).length;
    const total = this.installResults.length;
    const heading =
      successCount === total
        ? `installed ${total} selected`
        : `${successCount}/${total} selected installed`;
    const messageWidth = Math.max(1, width - 8);
    return [
      this.fg("accent", truncateToWidth(`install results · ${heading}`, width, "")),
      "",
      ...this.installResults.map((result) =>
        this.fg(
          result.ok ? "success" : "error",
          `${result.ok ? "[ok]" : "[failed]"} ${truncateToWidth(result.message, messageWidth, "…")}`,
        ),
      ),
      "",
      this.fg("dim", "enter/esc close"),
    ];
  }
  installResult() {
    if (this.installResults.length === 0) return undefined;
    if (this.installResults.length === 1) {
      const result = this.installResults[0];
      if (result === undefined) return undefined;
      return { source: result.source, message: result.message, ok: result.ok };
    }
    const succeeded = this.installResults.filter((result) => result.ok);
    const failed = this.installResults.filter((result) => !result.ok);
    const source = this.installResults.map((result) => result.source).join(", ");
    const message =
      failed.length === 0
        ? `ext installed ${succeeded.length} selected extensions`
        : succeeded.length === 0
          ? `ext install failed for ${failed.length} selected extensions: ${failed
              .map((result) => result.name)
              .join(", ")}`
          : `ext installed ${succeeded.length} selected extensions; ${failed.length} failed: ${failed
              .map((result) => result.name)
              .join(", ")}`;
    return {
      source,
      message,
      ok: failed.length === 0,
      results: this.installResults,
    };
  }
  confirmLine(label, action) {
    return this.confirmAction === action
      ? this.fg("accent", `› ${label}`)
      : this.fg("dim", `  ${label}`);
  }
  footer(width) {
    const kb = getKeybindings();
    if (this.mode === "result") return [this.fg("dim", "enter/esc close")];
    const up = keyHint(kb.getKeys("tui.select.up"), "↑");
    const down = keyHint(kb.getKeys("tui.select.down"), "↓");
    const row = this.selectedRow();
    const segments = legendSegments(
      {
        mode: this.mode,
        searching: this.searchQuery !== "",
        detailFocused: this.detailFocused,
        action: row === undefined ? "none" : rowAction(row),
        selectedCount: this.selectedNames.size,
      },
      {
        move: `${up}${down}` === "↑↓" ? "↑↓" : `${up}/${down}`,
        confirm: keyHint(kb.getKeys("tui.select.confirm"), "enter"),
        cancel: keyHint(kb.getKeys("tui.select.cancel"), "esc"),
      },
    );
    return wrapLegend(segments, width).map((line) => this.fg("dim", line));
  }
}
