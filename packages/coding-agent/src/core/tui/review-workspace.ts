import {
  type Component,
  getKeybindings,
  type PointerIntent,
  type RenderContext,
  type TuiInputEvent,
  type TuiInputLayer,
  truncateToWidth,
  visibleWidth,
  wrapTextWithAnsi,
} from "@synthryn/sypi-tui";
import {
  createReviewWorkspaceState,
  projectReviewWorkspace,
  updateReviewSelector,
  type ReviewBranch,
  type ReviewDiffOverview,
  type ReviewFileStat,
  type ReviewFocus,
  type ReviewTicketCapability,
  type ReviewWorkspaceProjection,
  type ReviewWorkspaceState,
} from "../review-workspace.ts";

const MAX_BRANCH_ROWS = 8;
const MAX_OVERVIEW_ROWS = 8;
const NARROW_OVERVIEW_ROWS = 2;
const DEFAULT_VIEWPORT_ROWS = 40;
const FULLSCREEN_FRAME_COLUMNS = 6;
const NARROW_COLUMNS = 80 - FULLSCREEN_FRAME_COLUMNS;

export interface ReviewWorkspaceTheme {
  readonly accent: (text: string) => string;
  readonly muted: (text: string) => string;
  readonly selected: (text: string) => string;
  readonly added: (text: string) => string;
  readonly removed: (text: string) => string;
  readonly warning: (text: string) => string;
  /** Paint review data on the shared panel surface when the host provides it. */
  readonly surface?: (text: string, width: number) => string;
}

export interface ReviewWorkspaceResult {
  readonly destination: string;
  readonly source: string;
  readonly ticket?: string;
}

export interface ReviewWorkspaceOptions {
  readonly branches: readonly ReviewBranch[];
  readonly overview: ReviewDiffOverview;
  /** Load the exact three-dot summary for a newly selected comparison. */
  readonly loadOverview?: (destination: string, source: string) => Promise<ReviewDiffOverview>;
  /** Ask the owning shared board to paint an asynchronous overview update. */
  readonly requestRender?: () => void;
  readonly ticketCapability?: ReviewTicketCapability;
  readonly theme: ReviewWorkspaceTheme;
  readonly onDone: (result: ReviewWorkspaceResult | undefined) => void;
}

interface SelectorRows {
  readonly focus: "destination" | "source";
  readonly label: string;
  readonly query: string;
  readonly rows: readonly ReviewBranch[];
}

function printable(data: string): boolean {
  return Array.from(data).length === 1 && data >= " " && data !== "\u007f";
}

function appendTicket(ticket: string | undefined, data: string): string {
  if (data === "\u007f" || data === "\b")
    return Array.from(ticket ?? "")
      .slice(0, -1)
      .join("");
  return printable(data) ? `${ticket ?? ""}${data}`.slice(0, 48) : (ticket ?? "");
}

/** Fullscreen branch comparison workspace. It only returns a read-only review intent. */
export class ReviewWorkspaceComponent implements Component {
  readonly inputLayer: TuiInputLayer = {
    pointerPolicy: "full",
    handleInput: (event) => this.handleTuiInput(event),
  };
  private readonly options: ReviewWorkspaceOptions;
  private state: ReviewWorkspaceState;
  private destinationCursor = 0;
  private sourceCursor = 0;
  private showHelp = false;
  private overview: ReviewDiffOverview;
  private overviewComparison: string | undefined;
  private overviewLoading = false;
  private overviewError: string | undefined;
  /** Last projection, keyed on the inputs that produce it. `state` is replaced
   *  wholesale on every edit, so identity is a sound cache key. */
  private projected:
    | {
        state: ReviewWorkspaceState;
        overview: ReviewDiffOverview;
        value: ReviewWorkspaceProjection;
      }
    | undefined;

  constructor(options: ReviewWorkspaceOptions) {
    this.options = options;
    this.state = createReviewWorkspaceState(options.branches);
    this.overview = options.overview;
    this.overviewComparison = this.comparison();
  }

  invalidate(): void {}

  render(width: number, context?: RenderContext): string[] {
    return this.renderViewport(width, DEFAULT_VIEWPORT_ROWS, context);
  }

  renderViewport(width: number, rows: number, context?: RenderContext): string[] {
    const available = Math.max(1, Math.floor(width));
    const height = Number.isFinite(rows) ? Math.max(1, Math.floor(rows)) : DEFAULT_VIEWPORT_ROWS;
    const projection = this.projection();
    const heading = this.options.theme.accent(
      available < NARROW_COLUMNS ? "review · comparison" : "review · select destination and source",
    );
    const summary = this.comparisonSummary(
      available,
      projection.comparison,
      projection.validation.kind,
    );
    const destination: SelectorRows = {
      focus: "destination",
      label: "destination",
      query: this.state.destination.query,
      rows: projection.destination,
    };
    const source: SelectorRows = {
      focus: "source",
      label: "source",
      query: this.state.source.query,
      rows: projection.source,
    };
    const footer = this.legend(available);
    this.publishCancelSurface(context, available, height);
    if (this.showHelp) {
      return this.fitViewport(
        [
          heading,
          this.sectionHeading("keyboard & pointer", available),
          this.options.theme.muted("tab or shift+tab focus · type filters branch selectors"),
          this.options.theme.muted("↑↓/wheel move · enter or click selects"),
          this.options.theme.muted("esc close · ? returns to workspace"),
        ],
        footer,
        available,
        height,
      );
    }

    const action = this.actionLines(available, projection);
    const branchHeading = this.sectionHeading("branches", available);
    const diffHeading = this.sectionHeading("diff overview", available);
    const actionHeading = this.sectionHeading("review action", available);
    const minBranchBody = this.renderBranches(available, undefined, destination, source, 1);
    const minimumDiffRows = available < NARROW_COLUMNS ? 2 : 1;
    const fixedRows =
      1 +
      summary.length +
      1 +
      minBranchBody.length +
      1 +
      minimumDiffRows +
      1 +
      action.length +
      footer.length;
    const flexibleRows = Math.max(0, height - fixedRows);
    const branchRows = Math.min(MAX_BRANCH_ROWS, 1 + Math.floor(flexibleRows / 2));
    const header = [heading, ...summary];
    const branchStart = header.length + 1;
    const branchBody = this.renderBranches(
      available,
      context?.offset(branchStart),
      destination,
      source,
      branchRows,
    );
    const diffBudget = Math.max(
      1,
      height - header.length - 1 - branchBody.length - 1 - 1 - action.length - footer.length,
    );
    const diffBody = this.overviewLines(available, projection, diffBudget);
    return this.fitViewport(
      [...header, branchHeading, ...branchBody, diffHeading, ...diffBody, actionHeading, ...action],
      footer,
      available,
      height,
    );
  }

  private comparisonSummary(
    width: number,
    comparison: string | undefined,
    validation: string,
  ): string[] {
    if (comparison === undefined)
      return wrapTextWithAnsi(this.options.theme.warning(validationMessage(validation)), width);
    if (width >= NARROW_COLUMNS) return [this.options.theme.accent(`comparison  ${comparison}`)];
    const separator = comparison.indexOf("...");
    if (separator < 0) return [this.options.theme.accent(truncateToWidth(comparison, width, ""))];
    const destination = comparison.slice(0, separator);
    const source = comparison.slice(separator + 3);
    return [
      this.options.theme.accent(truncateToWidth(`${destination}...`, width, "")),
      this.options.theme.accent(truncateToWidth(source, width, "")),
    ];
  }

  private sectionHeading(label: string, width: number): string {
    return this.options.theme.accent(truncateToWidth(label, width, ""));
  }

  private legend(width: number): string[] {
    const hints = [
      "tab focus",
      "type filter",
      "↑↓/wheel move",
      "enter/click select",
      "? help",
      "esc close",
    ];
    const lines: string[] = [];
    let current = "";
    for (const hint of hints) {
      const candidate = current === "" ? hint : `${current} · ${hint}`;
      if (current !== "" && candidate.length > width) {
        lines.push(this.options.theme.muted(current));
        current = hint;
      } else {
        current = candidate;
      }
    }
    if (current !== "") lines.push(this.options.theme.muted(current));
    return lines.length > 0 ? lines : [this.options.theme.muted("esc close")];
  }

  private fitViewport(
    content: readonly string[],
    footer: readonly string[],
    width: number,
    height: number,
  ): string[] {
    const footerRows = Math.min(height, footer.length);
    const visibleFooter = footer
      .slice(footer.length - footerRows)
      .map((line) => truncateToWidth(line, width, "…"));
    const contentRows = Math.max(0, height - visibleFooter.length);
    const visibleContent = content.slice(0, contentRows).map((line) => {
      const clipped = truncateToWidth(line, width, "…");
      return clipped;
    });
    while (visibleContent.length < contentRows) visibleContent.push("");
    return [...visibleContent, ...visibleFooter];
  }

  private panel(line: string, width: number): string {
    const clipped = truncateToWidth(line, width, "");
    return this.options.theme.surface?.(clipped, width) ?? clipped;
  }

  private panelLines(line: string, width: number): string[] {
    return wrapTextWithAnsi(line, width).map((part) => this.panel(part, width));
  }

  private publishCancelSurface(
    context: RenderContext | undefined,
    width: number,
    height: number,
  ): void {
    context?.publish({
      id: "review-cancel-surface",
      column: 0,
      row: 0,
      width,
      height,
      handlePointer: (intent) => {
        if (intent.kind === "dismiss") this.options.onDone(undefined);
      },
    });
  }

  private actionLines(width: number, projection: ReviewWorkspaceProjection): string[] {
    const ticket = projection.ticket.available
      ? `ticket: ${this.state.ticket?.trim() || "optional"}`
      : projection.ticket.message;
    const ticketLine =
      this.state.focus === "ticket"
        ? this.options.theme.selected(`> ${ticket}`)
        : this.options.theme.muted(`  ${ticket}`);
    const lines = this.panelLines(ticketLine, width);
    if (width >= NARROW_COLUMNS) {
      const status =
        projection.validation.kind === "ready"
          ? "ready · enter/click review"
          : `pending · ${validationMessage(projection.validation.kind)}`;
      lines.push(this.options.theme.muted(truncateToWidth(status, width, "")));
    }
    return lines;
  }

  private renderBranches(
    width: number,
    context: RenderContext | undefined,
    destination: SelectorRows,
    source: SelectorRows,
    maxRows: number,
  ): string[] {
    return width < NARROW_COLUMNS
      ? this.renderNarrow(width, context, destination, source, maxRows)
      : this.renderColumns(width, context, destination, source, maxRows);
  }

  handleInput(data: string): void {
    if (data === "?") {
      this.showHelp = !this.showHelp;
      return;
    }
    if (data === "\u001b") {
      this.options.onDone(undefined);
      return;
    }
    if (data === "\t") {
      this.focusNext(1);
      return;
    }
    if (data === "\u001b[Z") {
      this.focusNext(-1);
      return;
    }
    if (this.state.focus === "ticket") {
      if (data === "\r" || data === "\n") this.state = { ...this.state, focus: "overview" };
      else this.state = { ...this.state, ticket: appendTicket(this.state.ticket, data) };
      return;
    }
    if (this.state.focus === "overview") {
      if (data === "\r" || data === "\n") this.submit();
      return;
    }
    this.handleSelectorInput(this.state.focus, data);
  }

  private handleTuiInput(event: TuiInputEvent): void {
    if (event.type === "key") this.handleInput(event.data);
  }

  private selector(focus: "destination" | "source"): SelectorRows {
    const projection = this.projection();
    return {
      focus,
      label: focus,
      query: this.state[focus].query,
      rows: projection[focus],
    };
  }

  private handleSelectorInput(focus: "destination" | "source", data: string): void {
    const rows = this.selector(focus).rows;
    const keybindings = getKeybindings();
    if (keybindings.matches(data, "tui.select.up")) {
      this.moveCursor(focus, -1, rows.length);
      return;
    }
    if (keybindings.matches(data, "tui.select.down")) {
      this.moveCursor(focus, 1, rows.length);
      return;
    }
    if (data === "\r" || data === "\n") {
      this.choose(focus, this.cursor(focus), rows);
      return;
    }
    if (data === "\u007f" || data === "\b" || printable(data)) {
      const query =
        data === "\u007f" || data === "\b"
          ? Array.from(this.state[focus].query).slice(0, -1).join("")
          : `${this.state[focus].query}${data}`;
      this.state = updateReviewSelector(this.state, focus, { query });
      this.setCursor(focus, 0);
    }
  }

  private renderNarrow(
    width: number,
    context: RenderContext | undefined,
    destination: SelectorRows,
    source: SelectorRows,
    maxRows: number,
  ): string[] {
    const active = this.state.focus === "source" ? source : destination;
    const hidden = active.focus === "source" ? destination : source;
    return [
      this.options.theme.muted(`tab → ${hidden.label}`),
      ...this.renderSelector(active, width, 0, context?.offset(1), maxRows),
    ];
  }

  private renderColumns(
    width: number,
    context: RenderContext | undefined,
    destination: SelectorRows,
    source: SelectorRows,
    maxRows: number,
  ): string[] {
    const leftWidth = Math.max(20, Math.floor((width - 3) / 2));
    const rightWidth = Math.max(20, width - leftWidth - 3);
    const left = this.renderSelector(destination, leftWidth, 0, context, maxRows);
    const right = this.renderSelector(source, rightWidth, leftWidth + 3, context, maxRows);
    const lines: string[] = [];
    for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
      const leftLine = left[index] ?? "";
      const rightLine = right[index] ?? "";
      lines.push(`${padVisible(leftLine, leftWidth)} │ ${rightLine}`);
    }
    return lines;
  }

  private renderSelector(
    selector: SelectorRows,
    width: number,
    column: number,
    context: RenderContext | undefined,
    maxRows: number,
  ): string[] {
    const active = this.state.focus === selector.focus;
    const title = `${active ? "[" : " "}${selector.label}${active ? "]" : " "}  filter: ${selector.query || "all"}`;
    const lines = [this.panel(this.options.theme.muted(truncateToWidth(title, width, "")), width)];
    const shownLimit = Math.max(1, Math.floor(maxRows));
    if (selector.rows.length === 0) {
      const empty =
        selector.query === ""
          ? "no matching branches"
          : `no matching branches — backspace to clear "${selector.query}"`;
      lines.push(...this.panelLines(this.options.theme.warning(`  ${empty}`), width));
      return lines;
    }
    const itemLimit = Math.max(
      1,
      Math.min(
        selector.rows.length,
        selector.rows.length > shownLimit ? shownLimit - 1 : shownLimit,
      ),
    );
    const cursor = this.cursor(selector.focus);
    const start = Math.min(
      Math.max(0, cursor - itemLimit + 1),
      Math.max(0, selector.rows.length - itemLimit),
    );
    const shown = selector.rows.slice(start, start + itemLimit);
    for (const [offset, branch] of shown.entries()) {
      const index = start + offset;
      const selected = active && cursor === index;
      const mark = branch.default ? "base" : branch.current ? "head" : "    ";
      const text = truncateToWidth(`${selected ? ">" : " "} ${branch.ref}  ${mark}`, width, "");
      lines.push(this.panel(selected ? this.options.theme.selected(text) : text, width));
      context?.publish({
        id: `review-${selector.focus}-${branch.ref}`,
        column,
        row: lines.length - 1,
        width: Math.max(1, width),
        height: 1,
        handlePointer: (intent) => this.handlePointer(selector.focus, index, selector.rows, intent),
      });
    }
    if (itemLimit < selector.rows.length) {
      lines.push(
        this.panel(
          this.options.theme.muted(
            `  ${start + 1}-${start + itemLimit} of ${selector.rows.length}`,
          ),
          width,
        ),
      );
    }
    return lines;
  }

  private handlePointer(
    focus: "destination" | "source",
    index: number,
    rows: readonly ReviewBranch[],
    intent: PointerIntent,
  ): void {
    this.state = { ...this.state, focus };
    this.setCursor(focus, index);
    if (intent.kind === "activate") this.choose(focus, index, rows);
    if (intent.kind === "scroll") this.moveCursor(focus, intent.delta, rows.length);
    if (intent.kind === "dismiss") this.options.onDone(undefined);
  }

  private choose(
    focus: "destination" | "source",
    index: number,
    rows: readonly ReviewBranch[],
  ): void {
    const branch = rows[index];
    if (branch === undefined) return;
    this.state = updateReviewSelector(this.state, focus, { selected: branch.ref });
    void this.refreshOverview();
    this.focusNext(1);
  }

  private focusNext(direction: -1 | 1): void {
    const projection = this.projection();
    const focus: readonly ReviewFocus[] = projection.ticket.available
      ? ["destination", "source", "ticket", "overview"]
      : ["destination", "source", "overview"];
    const current = Math.max(0, focus.indexOf(this.state.focus));
    const next = (current + direction + focus.length) % focus.length;
    this.state = { ...this.state, focus: focus[next] ?? "destination" };
  }

  private cursor(focus: "destination" | "source"): number {
    return focus === "destination" ? this.destinationCursor : this.sourceCursor;
  }

  private setCursor(focus: "destination" | "source", value: number): void {
    if (focus === "destination") this.destinationCursor = Math.max(0, value);
    else this.sourceCursor = Math.max(0, value);
  }

  private moveCursor(focus: "destination" | "source", delta: number, count: number): void {
    if (count <= 0) return;
    this.setCursor(focus, (this.cursor(focus) + delta + count) % count);
  }

  private overviewLines(
    width: number,
    projection: ReviewWorkspaceProjection,
    maxRows: number,
  ): string[] {
    const limit = Math.max(1, Math.floor(maxRows));
    if (this.overviewLoading) {
      return this.panelLines(
        this.options.theme.muted("updating selected comparison …"),
        width,
      ).slice(0, limit);
    }
    if (this.overviewError !== undefined) {
      return [
        ...this.panelLines(this.options.theme.warning(this.overviewError), width),
        ...this.panelLines(
          this.options.theme.muted("change a branch or retry selection to refresh"),
          width,
        ),
      ].slice(0, limit);
    }
    const compact = width < NARROW_COLUMNS;
    const totals = compact
      ? [
          `${projection.overview.filesChanged} files`,
          `+${projection.overview.additions} -${projection.overview.deletions}`,
        ]
      : [
          `${projection.overview.filesChanged} files  ${projection.overview.additions} additions  ${projection.overview.deletions} deletions`,
        ];
    const lines = totals.map((line) => this.panel(truncateToWidth(line, width, ""), width));
    if (lines.length >= limit) return lines.slice(0, limit);
    const fileLimit = compact ? NARROW_OVERVIEW_ROWS : MAX_OVERVIEW_ROWS;
    const previewCount = Math.min(
      fileLimit,
      projection.overview.files.length,
      Math.max(0, limit - lines.length),
    );
    for (const file of projection.overview.files.slice(0, previewCount)) {
      lines.push(this.panel(this.fileOverviewLine(file, width), width));
    }
    const hiddenFiles = projection.overview.files.length - previewCount;
    if (hiddenFiles > 0 && lines.length < limit) {
      lines.push(
        ...this.panelLines(
          this.options.theme.muted(`and ${hiddenFiles} more changed files`),
          width,
        ),
      );
    }
    if (projection.overview.capped && lines.length < limit) {
      lines.push(
        ...this.panelLines(
          this.options.theme.warning(
            "diff preview is capped; review uses complete changed-file list",
          ),
          width,
        ),
      );
    }
    return lines.slice(0, limit);
  }

  private fileOverviewLine(file: ReviewFileStat, width: number): string {
    const additions = this.options.theme.added(`+${file.additions}`);
    const deletions = this.options.theme.removed(`-${file.deletions}`);
    const counts = `${additions} ${deletions}`;
    const pathWidth = Math.max(1, width - visibleWidth(counts) - 1);
    return `${truncateToWidth(file.path, pathWidth, "…")} ${counts}`;
  }

  private submit(): void {
    const projection = this.projection();
    if (projection.validation.kind !== "ready") return;
    const ticket = this.state.ticket?.trim();
    this.options.onDone({
      destination: projection.validation.destination,
      source: projection.validation.source,
      ...(ticket === undefined || ticket === "" ? {} : { ticket }),
    });
  }

  private comparison(): string | undefined {
    return projectReviewWorkspace(
      this.options.branches,
      this.state,
      this.overview,
      this.options.ticketCapability,
    ).comparison;
  }

  private activeOverview(): ReviewDiffOverview {
    return this.overviewLoading || this.overviewError !== undefined ? NO_OVERVIEW : this.overview;
  }

  /** The derived view of branches + state + overview, computed once per change.
   *  render() and every input handler read the same one, so a frame can never
   *  be composed from two projections that disagree. */
  private projection(): ReviewWorkspaceProjection {
    const overview = this.activeOverview();
    const cached = this.projected;
    if (cached !== undefined && cached.state === this.state && cached.overview === overview) {
      return cached.value;
    }
    const value = projectReviewWorkspace(
      this.options.branches,
      this.state,
      overview,
      this.options.ticketCapability,
    );
    this.projected = { state: this.state, overview, value };
    return value;
  }

  private async refreshOverview(): Promise<void> {
    const comparison = this.comparison();
    const loadOverview = this.options.loadOverview;
    if (comparison === undefined || loadOverview === undefined) return;
    if (comparison === this.overviewComparison) {
      // Re-selecting an already-loaded comparison while a stale load for a
      // DIFFERENT comparison is still in flight: that load's `finally` checks
      // against its own captured comparison, which no longer matches, so it
      // will never clear the loading state it set. Clear it here instead.
      if (this.overviewLoading || this.overviewError !== undefined) {
        this.overviewLoading = false;
        this.overviewError = undefined;
        this.options.requestRender?.();
      }
      return;
    }
    const [destination, source] = comparison.split("...");
    if (destination === undefined || source === undefined) return;
    this.overviewLoading = true;
    this.overviewError = undefined;
    this.options.requestRender?.();
    try {
      const overview = await loadOverview(destination, source);
      if (this.comparison() !== comparison) return;
      this.overview = overview;
      this.overviewComparison = comparison;
    } catch (error: unknown) {
      if (this.comparison() !== comparison) return;
      this.overviewError =
        error instanceof Error
          ? `could not refresh diff overview: ${error.message}`
          : "could not refresh diff overview";
    } finally {
      if (this.comparison() === comparison) {
        this.overviewLoading = false;
        this.options.requestRender?.();
      }
    }
  }
}

/** Stable identity so a loading/errored frame does not defeat the projection
 *  cache with a fresh empty object on every call. */
const NO_OVERVIEW: ReviewDiffOverview = { files: [], capped: false };

function validationMessage(kind: string): string {
  if (kind === "missing-destination") return "choose a destination branch";
  if (kind === "missing-source") return "choose a source branch";
  if (kind === "invalid-ticket") return "ticket key needs PROJ-123 format";
  if (kind === "ticket-unavailable") return "ticket integration is unavailable";
  return "select valid branches";
}

function padVisible(text: string, width: number): string {
  return text + " ".repeat(Math.max(0, width - visibleWidth(text)));
}
