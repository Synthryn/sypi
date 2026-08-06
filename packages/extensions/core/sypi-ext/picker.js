/**
 * sypi-ext/picker — the /extensions board content.
 *
 * A two-pane picker in the settings-selector wide layout: the extension list
 * in the sidebar and a description pane for the selected entry on the right
 * (divider between, focused pane accented while the receded pane faints);
 * narrow terminals stack the list over the pane instead. The pane shows the
 * model-context token delta each extension costs, measured from the live
 * tool registry for installed extensions (see {@link measureTokenFacts}); a
 * catalog entry without installed code shows "—" rather than an invented
 * number. Install confirmation lives inside the picker: Enter on an
 * available row switches the pane to an inline confirm step (requirement
 * disclosure and integrity stay visible), and accepting runs the install
 * with a staged progress bar in the pane.
 */
import {
  fillMeter,
  getSelectListTheme,
  keyValue,
  span,
} from "@synthryn/sypi-coding-agent/extension-api";
import { getKeybindings, SelectList, truncateToWidth } from "@synthryn/sypi-tui";
import { searchIndex } from "./catalog.js";
import {
  BOARD_LAYOUT,
  BOARD_MAX_VISIBLE,
  clipRows,
  costNote,
  costText,
  HEADER_ROWS,
  INSTALL_TICK_MS,
  installStatusLine,
  isPresentRow,
  keyHint,
  legendSegments,
  padTo,
  removalDisclosure,
  requirementDisclosure,
  requirementsText,
  rowAction,
  SIDEBAR_FRACTION,
  SIDEBAR_MAX,
  SIDEBAR_MIN,
  SQ,
  toolsText,
  boardBodyRows,
  WIDE_MIN_COLUMNS,
  wrapLegend,
} from "./picker-support.js";
export { measureTokenFacts, requirementDisclosure, toolWireTokens } from "./picker-support.js";
/** Browse/confirm/install state machine; esc walks back a step at a time. */
export class ExtensionPicker {
  list;
  items;
  rows;
  tokenFacts;
  fg;
  requestRender;
  done;
  performInstall;
  performRemove;
  now;
  mode = "browse";
  confirmKind = "install";
  focus = "list";
  selectedName;
  searchQuery = "";
  confirmAction = 0;
  installStage = "check";
  installStartedAt = 0;
  ticker;
  inputLayer = {
    pointerPolicy: "full",
    handleInput: (event) => this.handleLayerInput(event),
  };
  constructor(options) {
    this.rows = options.rows;
    this.tokenFacts = options.tokenFacts;
    this.fg = options.fg;
    this.requestRender = options.requestRender;
    this.done = options.done;
    this.performInstall = options.performInstall;
    this.performRemove = options.performRemove;
    this.now = options.now ?? Date.now;
    this.items = [];
    this.selectedName = "";
    this.list = new SelectList([], BOARD_MAX_VISIBLE, getSelectListTheme(), BOARD_LAYOUT);
    this.attachListHandlers();
    this.rebuildList();
  }
  attachListHandlers() {
    this.list.onSelectionChange = (item) => {
      this.selectedName = item.value;
    };
    this.list.onSelect = (item) => this.activateRow(item.value);
    this.list.onCancel = () => this.done(undefined);
  }
  /** Rebuild the sidebar items from the rows the current search query leaves. */
  rebuildList() {
    const query = this.searchQuery.trim();
    const entries = searchIndex(
      { version: 2, extensions: this.rows.map((row) => row.entry) },
      query,
    );
    const matches = new Set(entries.map((entry) => entry.name));
    this.items = this.rows
      .filter((row) => matches.has(row.entry.name))
      .map((row) => ({
        value: row.entry.name,
        label: `${isPresentRow(row) ? "installed" : "available"}  ${row.entry.name}`,
        description: row.entry.summary,
      }));
    this.list = new SelectList(this.items, BOARD_MAX_VISIBLE, getSelectListTheme(), BOARD_LAYOUT);
    this.attachListHandlers();
    this.selectedName = this.items[0]?.value ?? "";
  }
  handleLayerInput(event) {
    if (event.type === "key") {
      this.handleInput(event.data);
      return;
    }
    if (this.mode === "browse" && this.focus === "list") this.list.inputLayer.handleInput(event);
  }
  selectedRow() {
    return this.rows.find((row) => row.entry.name === this.selectedName);
  }
  activateRow(name) {
    const row = this.rows.find((candidate) => candidate.entry.name === name);
    if (row !== undefined) this.beginAction(row);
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
    this.confirmAction = 0;
    this.focus = "pane";
  }
  completeRemove(row) {
    const result = this.performRemove(row);
    this.done({ source: row.source, message: result.message, ok: result.ok });
  }
  async startInstall(row) {
    this.mode = "installing";
    this.installStage = "check";
    this.installStartedAt = this.now();
    this.ticker = setInterval(() => this.requestRender(), INSTALL_TICK_MS);
    this.ticker.unref?.();
    try {
      const result = await this.performInstall(row, (stage) => {
        this.installStage = stage;
        this.requestRender();
      });
      this.stopTicker();
      this.done({ source: row.source, message: result.message, ok: result.ok });
    } catch (error) {
      this.stopTicker();
      this.done({
        source: row.source,
        message: `ext install failed for ${row.source}: ${error instanceof Error ? error.message : String(error)}`,
        ok: false,
      });
    }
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
      case "confirm":
        this.handleConfirmKey(key);
        return;
      case "browse":
        this.handleBrowseKey(key);
        return;
    }
  }
  handleConfirmKey(key) {
    const kb = getKeybindings();
    if (key === "\t" || key === "\u001b[Z" || kb.matches(key, "tui.select.cancel")) {
      this.mode = "browse";
      this.focus = "list";
      return;
    }
    if (kb.matches(key, "tui.select.up")) {
      this.confirmAction = 1;
      return;
    }
    if (kb.matches(key, "tui.select.down")) {
      this.confirmAction = 0;
      return;
    }
    if (kb.matches(key, "tui.select.confirm")) {
      const row = this.selectedRow();
      if (row === undefined) return;
      if (this.confirmAction !== 0) {
        this.mode = "browse";
        this.focus = "list";
        return;
      }
      if (this.confirmKind === "remove") this.completeRemove(row);
      else void this.startInstall(row);
    }
  }
  handleBrowseKey(key) {
    const kb = getKeybindings();
    if (this.focus === "list") {
      if (key === "\t" || key === "\u001b[Z" || key === "\u001b[C") {
        this.focus = "pane";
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
      if (this.isSearchCharacter(key)) {
        this.searchQuery += key;
        this.rebuildList();
        this.requestRender();
        return;
      }
      this.list.handleInput(key);
      return;
    }
    if (key === "\t" || key === "\u001b[Z" || key === "\u001b[D") {
      this.focus = "list";
      return;
    }
    if (kb.matches(key, "tui.select.cancel")) {
      this.focus = "list";
      return;
    }
    if (kb.matches(key, "tui.select.confirm")) {
      const row = this.selectedRow();
      if (row !== undefined) this.beginAction(row);
    }
  }
  /** A printable character appends to the search; control sequences pass on. */
  isSearchCharacter(key) {
    if (key.length !== 1) return false;
    const code = key.charCodeAt(0);
    return code > 31 && code !== 127;
  }
  invalidate() {
    this.list.invalidate();
  }
  dispose() {
    this.stopTicker();
  }
  render(width, context) {
    return width < WIDE_MIN_COLUMNS
      ? this.renderNarrow(width, context)
      : this.renderWide(width, context);
  }
  /**
   * The sidebar list, or the picker-owned empty state when a search leaves
   * nothing. The context reaches the list only while browsing, so its rows
   * publish pointer regions exactly when a click on them is meaningful.
   */
  renderList(width, context) {
    if (this.items.length === 0) {
      return [
        this.fg(
          "dim",
          truncateToWidth(`no extensions match ${this.searchQuery.trim()}`, width, "…"),
        ),
        this.fg("dim", "esc clears"),
      ];
    }
    return this.list.render(width, this.mode === "browse" ? context : undefined);
  }
  renderWide(width, context) {
    const sidebarWidth = Math.min(
      SIDEBAR_MAX,
      Math.max(SIDEBAR_MIN, Math.floor(width * SIDEBAR_FRACTION)),
    );
    const contentWidth = Math.max(16, width - sidebarWidth - 3);
    const inList = this.focus === "list";
    const header = [this.paneLabelsRow(sidebarWidth, contentWidth, inList), ""];
    const footer = this.footer(width);
    const bodyRows = Math.max(1, boardBodyRows() - header.length - 1 - footer.length);
    const listLines = this.renderList(sidebarWidth, context?.offset(HEADER_ROWS));
    const paneLines = this.renderPane(contentWidth);
    // The gutter thickens against whichever pane is focused: a colour swap
    // alone leans on SGR faint (`faintPaneLine`), which some terminals render
    // identically to normal text, leaving tab with no visible effect.
    const bar = this.fg("borderAccent", SQ.v);
    const gutter = inList ? `${bar}${SQ.v} ` : ` ${SQ.v}${bar}`;
    const body = [];
    for (let index = 0; index < bodyRows; index += 1) {
      const left = inList ? (listLines[index] ?? "") : this.faintPaneLine(listLines[index] ?? "");
      const right = inList ? this.faintPaneLine(paneLines[index] ?? "") : (paneLines[index] ?? "");
      body.push(`${padTo(left, sidebarWidth)}${gutter}${right}`);
    }
    return [...header, ...body, "", ...footer];
  }
  renderNarrow(width, context) {
    const headline = this.searchQuery === "" ? this.selectedName : `search: ${this.searchQuery}`;
    const header = [this.fg("accent", truncateToWidth(`extensions · ${headline}`, width, "")), ""];
    const footer = this.footer(width);
    const bodyRows = Math.max(1, boardBodyRows() - header.length - 1 - footer.length);
    const paneLines = this.renderPane(width);
    const listRows = Math.max(3, bodyRows - paneLines.length - 1);
    // The stacked layout slices the list, so rows the pane covers must not
    // keep pointer regions.
    const listLines = this.renderList(
      width,
      context === undefined ? undefined : clipRows(context.offset(HEADER_ROWS), listRows),
    );
    const shownList = listLines.slice(0, listRows);
    const body = [...shownList];
    if (paneLines.length > 0) {
      body.push(this.fg("dim", SQ.h.repeat(width)));
      body.push(...paneLines.slice(0, Math.max(0, bodyRows - shownList.length - 1)));
    }
    return [...header, ...body, "", ...footer];
  }
  /** Pane anchor row: names each half of the split, focused side accented. */
  paneLabelsRow(sidebarWidth, contentWidth, inList) {
    const left = inList ? this.fg("accent", "extensions") : this.fg("dim", "extensions");
    const headline = this.searchQuery === "" ? this.selectedName : `search: ${this.searchQuery}`;
    const right = inList
      ? this.fg("dim", truncateToWidth(headline, contentWidth, ""))
      : this.fg("accent", truncateToWidth(headline, contentWidth, ""));
    return `${padTo(left, sidebarWidth)} ${SQ.v} ${right}`;
  }
  /** Recede one pane line with SGR faint, re-arming after inner colour resets. */
  faintPaneLine(line) {
    if (line === "") return line;
    const rearmed = line
      .replaceAll("\x1b[0m", "\x1b[0m\x1b[2m")
      .replaceAll("\x1b[22m", "\x1b[22m\x1b[2m");
    return `\x1b[2m${rearmed}\x1b[22m`;
  }
  renderPane(width) {
    const row = this.selectedRow();
    if (row === undefined) return [];
    switch (this.mode) {
      case "confirm":
        return this.renderConfirm(row, width);
      case "installing":
        return this.renderInstalling(row, width);
      case "browse":
        return this.renderInfo(row, width);
    }
  }
  renderInfo(row, width) {
    const fact = this.tokenFacts.get(row.source);
    const fields = [
      { label: "status", value: isPresentRow(row) ? "installed" : "available" },
      { label: "core", value: row.entry.core === true ? "core - ships in product" : "optional" },
      { label: "source", value: row.source },
      { label: "summary", value: row.entry.summary },
      ...(row.entry.category === undefined
        ? []
        : [{ label: "category", value: row.entry.category }]),
      { label: "context cost", value: costText(fact, row.entry) },
      { label: "extension api", value: row.entry.extensionApi },
      { label: "tools", value: toolsText(fact) },
      { label: "requirements", value: requirementsText(row.entry.requirements) },
      ...(row.entry.homepage === undefined
        ? []
        : [{ label: "homepage", value: row.entry.homepage }]),
      ...(row.entry.docs === undefined ? [] : [{ label: "docs", value: row.entry.docs }]),
    ];
    const lines = [
      this.fg(
        "accent",
        truncateToWidth(`${row.entry.core === true ? "core " : ""}${row.entry.name}`, width, ""),
      ),
    ];
    lines.push(
      ...keyValue(
        fields.map(({ label, value }) => ({
          label: span("dim", label),
          value: span("dim", value),
        })),
        this.fg,
        { gap: 2 },
      )(width),
    );
    lines.push(this.fg("dim", costNote(fact, row.entry)));
    lines.push("");
    lines.push(this.actionLine(row));
    return lines;
  }
  /** The pane's action row: the affordance, or why a shipped row has none. */
  actionLine(row) {
    const action = rowAction(row);
    if (action === "none") return this.fg("dim", "  ships in product - nothing to install");
    return this.focus === "pane" ? this.fg("accent", `› ${action}`) : this.fg("dim", `  ${action}`);
  }
  renderConfirm(row, width) {
    return this.confirmKind === "remove"
      ? this.renderRemoveConfirm(row, width)
      : this.renderInstallConfirm(row, width);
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
  renderInstallConfirm(row, width) {
    const lines = [this.fg("accent", truncateToWidth(`install ${row.entry.name}`, width, ""))];
    lines.push("");
    lines.push(
      ...keyValue(
        [
          {
            label: span("dim", "requirements"),
            value: span("dim", requirementDisclosure(row.source, row.entry.requirements)),
          },
        ],
        this.fg,
        { gap: 2 },
      )(width),
    );
    const integrity = row.entry.source.kind === "remote" ? row.entry.source.integrity : undefined;
    if (integrity !== undefined) lines.push(this.fg("dim", `integrity: ${integrity}`));
    lines.push("");
    lines.push(this.confirmLine("install now", 0));
    lines.push(this.confirmLine("cancel", 1));
    return lines;
  }
  renderInstalling(row, width) {
    const status = installStatusLine(
      this.installStage,
      this.now() - this.installStartedAt,
      width,
      fillMeter,
    );
    return [
      this.fg("accent", truncateToWidth(`installing ${row.entry.name}`, width, "")),
      "",
      this.fg("text", truncateToWidth(status, width, "")),
      "",
      this.fg("dim", "install in progress - esc cannot cancel"),
    ];
  }
  confirmLine(label, action) {
    return this.confirmAction === action
      ? this.fg("accent", `› ${label}`)
      : this.fg("dim", `  ${label}`);
  }
  /**
   * The board's only legend, derived from the binding table the input goes
   * through so a rebound key updates its own advertisement, and wrapped to the
   * surface rather than truncated — the frame's own hint is suppressed at the
   * mount, so this line is what teaches the keys. Bare `q` and tab are the
   * picker's hardcoded extras and are advertised as such.
   */
  footer(width) {
    const kb = getKeybindings();
    const up = keyHint(kb.getKeys("tui.select.up"), "↑");
    const down = keyHint(kb.getKeys("tui.select.down"), "↓");
    const row = this.selectedRow();
    const segments = legendSegments(
      {
        mode: this.mode,
        focus: this.focus,
        searching: this.searchQuery !== "",
        action: row === undefined ? "none" : rowAction(row),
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
