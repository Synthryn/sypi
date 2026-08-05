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
  HEADER_ROWS,
  INSTALL_TICK_MS,
  keyHint,
  padTo,
  requirementDisclosure,
  requirementsText,
  SIDEBAR_FRACTION,
  SIDEBAR_MAX,
  SIDEBAR_MIN,
  SQ,
  spinnerFrame,
  TOOL_NAMES_SHOWN,
  viewportRows,
  WIDE_MIN_COLUMNS,
} from "./picker-support.js";
export { measureTokenFacts, requirementDisclosure, toolWireTokens } from "./picker-support.js";
const STAGE_LABEL = {
  check: "checking source",
  write: "writing install list",
  fetch: "fetching package",
  enable: "enabling in profile",
  done: "done",
};
const STAGE_PERCENT = {
  check: 5,
  write: 25,
  fetch: 60,
  enable: 85,
  done: 100,
};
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
        label: `${row.installed ? "installed" : "available"}  ${row.entry.name}`,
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
    if (row === undefined) return;
    if (row.installed) {
      this.completeRemove(row);
      return;
    }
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
      if (this.confirmAction === 0) void this.startInstall(row);
      else {
        this.mode = "browse";
        this.focus = "list";
      }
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
      if (row === undefined) return;
      if (row.installed) this.completeRemove(row);
      else {
        this.mode = "confirm";
        this.confirmAction = 0;
        this.focus = "pane";
      }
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
   * Regions surface once the centered frame forwards its render context
   * (core/tui/selection.ts `frame` drops it today); keyboard is unaffected.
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
    const bodyRows = Math.max(1, viewportRows() - header.length - 2);
    const listLines = this.renderList(sidebarWidth, context?.offset(HEADER_ROWS));
    const paneLines = this.renderPane(contentWidth);
    const body = [];
    for (let index = 0; index < bodyRows; index += 1) {
      const left = inList ? (listLines[index] ?? "") : this.faintPaneLine(listLines[index] ?? "");
      const right = inList ? this.faintPaneLine(paneLines[index] ?? "") : (paneLines[index] ?? "");
      body.push(`${padTo(left, sidebarWidth)} ${SQ.v} ${right}`);
    }
    return [...header, ...body, "", this.footer()];
  }
  renderNarrow(width, context) {
    const headline = this.searchQuery === "" ? this.selectedName : `search: ${this.searchQuery}`;
    const header = [this.fg("accent", truncateToWidth(`extensions · ${headline}`, width, "")), ""];
    const footer = this.footer();
    const bodyRows = Math.max(1, viewportRows() - header.length - 2);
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
    return [...header, ...body, "", footer];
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
      { label: "status", value: row.installed ? "installed" : "available" },
      { label: "core", value: row.entry.core === true ? "core - ships in product" : "optional" },
      { label: "source", value: row.source },
      { label: "summary", value: row.entry.summary },
      ...(row.entry.category === undefined
        ? []
        : [{ label: "category", value: row.entry.category }]),
      { label: "context cost", value: this.costText(fact, row.entry) },
      { label: "extension api", value: row.entry.extensionApi },
      { label: "tools", value: this.toolsText(fact) },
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
    lines.push(this.fg("dim", this.costNote(fact, row.entry)));
    lines.push("");
    const action = row.installed ? "remove" : "install";
    lines.push(
      this.focus === "pane" ? this.fg("accent", `› ${action}`) : this.fg("dim", `  ${action}`),
    );
    return lines;
  }
  renderConfirm(row, width) {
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
    const percent = STAGE_PERCENT[this.installStage];
    const barWidth = Math.max(8, Math.min(24, width - 14));
    const bar = fillMeter(percent / 100, barWidth);
    const frame = spinnerFrame(Math.floor((this.now() - this.installStartedAt) / INSTALL_TICK_MS));
    const status = `${bar} ${String(percent).padStart(3, " ")}% ${frame} ${STAGE_LABEL[this.installStage]}`;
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
  costText(fact, entry) {
    if (fact !== undefined && fact.tokens !== undefined) return `~${fact.tokens} tok/request`;
    if (fact === undefined && entry.tokenCost !== undefined)
      return `~${entry.tokenCost} tok/request (listing)`;
    return "—";
  }
  costNote(fact, entry) {
    if (fact === undefined) {
      return entry.tokenCost === undefined
        ? "not installed - no code to measure"
        : "catalog estimate from registered tool schemas; live cost measured when installed";
    }
    if (fact.tokens === undefined) return "installed but unmeasurable - no attributable tools";
    if (fact.tools.length === 0) return "no tools registered - commands cost nothing";
    return "always-on tool cost per request; cacheable";
  }
  toolsText(fact) {
    if (fact === undefined) return "—";
    if (fact.tools.length === 0) return "(none)";
    const shown = fact.tools.slice(0, TOOL_NAMES_SHOWN).join(", ");
    const extra = fact.tools.length - TOOL_NAMES_SHOWN;
    return extra > 0 ? `${shown} +${extra}` : shown;
  }
  /**
   * The legend, derived from the binding table the input goes through, so a
   * rebound key updates its own advertisement. Bare `q` and tab are the
   * picker's hardcoded extras and are advertised as such.
   */
  footer() {
    const kb = getKeybindings();
    const up = keyHint(kb.getKeys("tui.select.up"), "↑");
    const down = keyHint(kb.getKeys("tui.select.down"), "↓");
    const move = `${up}${down}` === "↑↓" ? "↑↓" : `${up}/${down}`;
    const confirm = keyHint(kb.getKeys("tui.select.confirm"), "enter");
    const cancel = keyHint(kb.getKeys("tui.select.cancel"), "esc");
    switch (this.mode) {
      case "installing":
        return this.fg("dim", `installing - ${cancel} cannot cancel`);
      case "confirm":
        return this.fg("dim", `${move} choose · ${confirm} confirms · ${cancel} back`);
      default:
        if (this.focus === "list") {
          return this.searchQuery !== ""
            ? this.fg("dim", `type to refine · backspace edits · ${cancel} clears search`)
            : this.fg(
                "dim",
                `${move} move · type to search · ${confirm} installs or removes · tab opens the pane · q/${cancel} close`,
              );
        }
        return this.fg(
          "dim",
          `${confirm} installs or removes · tab or left returns to the list · q/${cancel} back to the list`,
        );
    }
  }
}
