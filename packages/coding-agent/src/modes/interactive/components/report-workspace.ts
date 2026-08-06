/**
 * Responsive editor for private structured reports.
 *
 * Rendering stays local and side-effect free. Saving, copying, and archiving
 * remain owned by the command loop so a pointer action cannot bypass privacy
 * screening or the clipboard transaction.
 */
import type {
  Component,
  PointerIntent,
  RenderContext,
  TuiInputEvent,
  TuiInputLayer,
} from "@synthryn/sypi-tui";
import { clampLines, truncateToWidth } from "@synthryn/sypi-tui";
import { hstack } from "../../../core/tui/layout.ts";
import { modalBodyRows } from "../../../core/tui/overlay.ts";
import {
  REPORT_IMPACTS,
  REPORT_KINDS,
  SAFE_CONTEXT_KEYS,
  screenDraftSecrets,
  selectSafeContext,
  validateDraft,
  type DraftField,
  type ReportDraft,
  type SafeContextKey,
  type SafeContextSource,
} from "../../../core/report-model.ts";

const COMPACT_COLUMNS = 80;
const WIDE_COLUMNS = 160;
/** Rows the two-pane layouts always need: heading, the seven fields, actions, status. */
const COMPACT_ROWS = 11;
/** Rows the drill-down never sheds: the focused field, its three actions, the status line. */
const DRILL_DOWN_FIXED_ROWS = 5;
const PREVIEW_ROWS = 4;
const FIELDS = ["kind", "title", "observed", "expected", "steps", "impact", "context"] as const;
type WorkspaceField = (typeof FIELDS)[number];
const ACTIONS = ["preview", "submit", "cancel"] as const;
type WorkspaceAction = (typeof ACTIONS)[number];

export interface ReportWorkspaceTheme {
  readonly accent: (text: string) => string;
  readonly muted: (text: string) => string;
  readonly selected: (text: string) => string;
  readonly warning: (text: string) => string;
}

export interface ReportWorkspaceOptions {
  readonly context: SafeContextSource;
  readonly theme: ReportWorkspaceTheme;
  readonly onDone: (draft: ReportDraft | undefined) => void;
}

function blankDraft(): ReportDraft {
  return {
    kind: "bug",
    title: "",
    observed: "",
    expected: "",
    steps: "",
    impact: "degraded",
  };
}

function printable(data: string): boolean {
  return [...data].length === 1 && data >= " " && data !== "\u007f";
}

function narrow(text: string, width: number): string {
  return truncateToWidth(text, Math.max(1, width), "");
}

function fieldLabel(field: WorkspaceField): string {
  const labels: Readonly<Record<WorkspaceField, string>> = {
    kind: "kind",
    title: "title",
    observed: "observed",
    expected: "expected",
    steps: "steps",
    impact: "impact",
    context: "safe context",
  };
  return labels[field];
}

function fieldQuestion(field: WorkspaceField): string {
  const questions: Readonly<Record<WorkspaceField, string>> = {
    kind: "what kind of issue is this?",
    title: "what is the issue?",
    observed: "what happened?",
    expected: "what should happen?",
    steps: "how can someone reproduce it?",
    impact: "how severe is the impact?",
    context: "which safe context should be included?",
  };
  return questions[field];
}

function cycle<T>(items: readonly T[], value: T, direction: -1 | 1): T {
  const index = Math.max(0, items.indexOf(value));
  return items[(index + direction + items.length) % items.length] ?? value;
}

/** Report editor; caller owns persistence and clipboard effects. */
export class ReportWorkspaceComponent implements Component {
  readonly inputLayer: TuiInputLayer = {
    pointerPolicy: "full",
    handleInput: (event) => this.handleTuiInput(event),
  };
  private readonly options: ReportWorkspaceOptions;
  private draft: ReportDraft = blankDraft();
  private focusIndex = 0;
  private contextCursor = 0;
  private message: string | undefined;

  constructor(options: ReportWorkspaceOptions) {
    this.options = options;
  }

  invalidate(): void {}

  render(width: number, context?: RenderContext): string[] {
    const available = Math.max(1, Math.floor(width));
    // The workspace mounts as a modal, so height is budgeted too: a short
    // viewport takes the drill-down even when it has the columns for a
    // two-pane layout, because a taller card loses its bottom border.
    const rows = modalBodyRows();
    if (available < COMPACT_COLUMNS || rows < COMPACT_ROWS) {
      return clampLines(this.renderDrillDown(available, context, rows), available);
    }
    if (available < WIDE_COLUMNS) {
      return clampLines(this.renderCompact(available, context), available);
    }
    return clampLines(this.renderWide(available, context), available);
  }

  handleInput(data: string): void {
    if (data === "\u001b") {
      this.options.onDone(undefined);
      return;
    }
    if (data === "\u0010") {
      this.preview();
      return;
    }
    if (data === "\u0013") {
      this.submit();
      return;
    }
    if (data === "\t") {
      this.moveFocus(1);
      return;
    }
    if (data === "\u001b[Z") {
      this.moveFocus(-1);
      return;
    }
    // Enter advances to the next field (wrapping) so a keystroke never
    // submits a half-written draft or swallows a line break the user meant
    // to keep. Saving is explicit: ctrl-s (or the submit action).
    if (data === "\r" || data === "\n") {
      this.moveFocus(1);
      return;
    }
    const field = this.focus;
    if (field === "kind") {
      if (data === "\u001b[A" || data === "k") this.setKind(-1);
      if (data === "\u001b[B" || data === "j") this.setKind(1);
      return;
    }
    if (field === "impact") {
      if (data === "\u001b[A" || data === "k") this.setImpact(-1);
      if (data === "\u001b[B" || data === "j") this.setImpact(1);
      return;
    }
    if (field === "context") {
      if (data === "\u001b[A" || data === "k")
        this.contextCursor = Math.max(0, this.contextCursor - 1);
      if (data === "\u001b[B" || data === "j")
        this.contextCursor = Math.min(
          Math.max(0, this.availableContextKeys().length - 1),
          this.contextCursor + 1,
        );
      if (data === " ") this.toggleContext(this.availableContextKeys()[this.contextCursor]);
      return;
    }
    this.edit(field, data);
  }

  private get focus(): WorkspaceField {
    return FIELDS[this.focusIndex] ?? "kind";
  }

  private handleTuiInput(event: TuiInputEvent): void {
    if (event.type === "key") this.handleInput(event.data);
  }

  private renderDrillDown(
    width: number,
    context: RenderContext | undefined,
    rows: number,
  ): string[] {
    const field = this.focus;
    const heading = [
      narrow(this.options.theme.accent(`report / ${fieldLabel(field)}`), width),
      narrow(this.options.theme.muted(`${fieldQuestion(field)} · ctrl-p preview`), width),
    ];
    // Shed the heading before the preview only after the preview is gone: the
    // pointer rows below are keyed off how many survive, never a fixed offset.
    const spare = Math.max(0, rows - DRILL_DOWN_FIXED_ROWS);
    const shownHeading = heading.slice(0, Math.min(heading.length, spare));
    const preview = this.previewLines(width).slice(
      0,
      Math.min(PREVIEW_ROWS, spare - shownHeading.length),
    );
    const fieldRow = shownHeading.length;
    context?.publish({
      id: `report-field:${field}`,
      column: 0,
      row: fieldRow,
      width,
      height: 1,
      handlePointer: (intent) => this.handleFieldPointer(field, intent),
    });
    const controls = this.controlLines(width, context?.offset(fieldRow + 1 + preview.length), true);
    return [
      ...shownHeading,
      this.fieldLine(field, width),
      ...preview,
      ...controls,
      narrow(this.options.theme.muted(this.message ?? "draft stays local until saved"), width),
    ];
  }

  private renderCompact(width: number, context: RenderContext | undefined): string[] {
    const formWidth = Math.max(20, Math.floor((width - 3) * 0.58));
    const body = hstack(
      [
        {
          child: (columnWidth) => this.formLines(columnWidth, context?.offset(1)),
          size: formWidth,
        },
        {
          child: (columnWidth) => [
            this.options.theme.accent("preview"),
            ...this.previewLines(columnWidth),
          ],
          size: "grow",
        },
      ],
      { gap: 3 },
    )(width);
    const controls = this.controlLines(width, context?.offset(body.length + 1), false);
    return [
      narrow(this.options.theme.accent("report draft"), width),
      ...body,
      ...controls,
      narrow(
        this.options.theme.muted(
          this.message ?? "tab fields · enter next · ctrl-p preview · ctrl-s save · esc close",
        ),
        width,
      ),
    ];
  }

  private renderWide(width: number, context: RenderContext | undefined): string[] {
    const railWidth = 23;
    const formWidth = Math.max(40, Math.floor((width - railWidth - 6) * 0.52));
    const body = hstack(
      [
        {
          child: (columnWidth) => this.railLines(columnWidth, context?.offset(1)),
          size: railWidth,
        },
        {
          child: (columnWidth) => this.formLines(columnWidth, context?.offset(1, railWidth + 3)),
          size: formWidth,
        },
        {
          child: (columnWidth) => [
            this.options.theme.accent("markdown preview"),
            ...this.previewLines(columnWidth),
          ],
          size: "grow",
        },
      ],
      { gap: 3 },
    )(width);
    const controls = this.controlLines(width, context?.offset(body.length + 1), false);
    return [
      narrow(this.options.theme.accent("report draft · local only"), width),
      ...body,
      ...controls,
      narrow(
        this.options.theme.muted(
          this.message ??
            "tab fields · enter next · ↑↓ choose · ctrl-p preview · ctrl-s save · esc close",
        ),
        width,
      ),
    ];
  }

  private railLines(width: number, context: RenderContext | undefined): string[] {
    return [
      this.options.theme.muted("fields"),
      ...FIELDS.map((field, index) => {
        const line = narrow(`${this.focusIndex === index ? ">" : " "} ${fieldLabel(field)}`, width);
        context?.publish({
          id: `report-field:${field}`,
          column: 0,
          row: index + 1,
          width,
          height: 1,
          handlePointer: (intent) => this.handleFieldPointer(field, intent),
        });
        return this.focusIndex === index ? this.options.theme.selected(line) : line;
      }),
    ];
  }

  private formLines(width: number, context: RenderContext | undefined): string[] {
    const lines: string[] = [this.options.theme.accent("editor")];
    for (const [index, field] of FIELDS.entries()) {
      const line = this.fieldLine(field, width);
      lines.push(this.focusIndex === index ? this.options.theme.selected(line) : line);
      context?.publish({
        id: `report-field:${field}`,
        column: 0,
        row: index + 1,
        width,
        height: 1,
        handlePointer: (intent) => this.handleFieldPointer(field, intent),
      });
    }
    return lines;
  }

  private fieldLine(field: WorkspaceField, width: number): string {
    if (field === "kind") return narrow(`kind: ${this.draft.kind}`, width);
    if (field === "impact") return narrow(`impact: ${this.draft.impact}`, width);
    if (field === "context") {
      const selected = Object.keys(this.draft.context ?? {}).join(", ") || "none";
      return narrow(`safe context: ${selected}`, width);
    }
    return narrow(`${fieldLabel(field)}: ${this.draft[field] || "-"}`, width);
  }

  private controlLines(
    width: number,
    context: RenderContext | undefined,
    stacked: boolean,
  ): string[] {
    if (stacked) {
      return ACTIONS.map((action, index) => {
        const label = this.actionLabel(action, true);
        context?.publish({
          id: `report-action:${action}`,
          column: 0,
          row: index,
          width: Math.max(1, width),
          height: 1,
          handlePointer: (intent) => this.handleActionPointer(action, intent),
        });
        return narrow(label, width);
      });
    }
    const labels = ACTIONS.map((action) => this.actionLabel(action, false));
    const separator = " · ";
    let column = 0;
    for (const [index, action] of ACTIONS.entries()) {
      const label = labels[index] ?? action;
      context?.publish({
        id: `report-action:${action}`,
        column,
        row: 0,
        width: Math.max(1, label.length),
        height: 1,
        handlePointer: (intent) => this.handleActionPointer(action, intent),
      });
      column += label.length + separator.length;
    }
    return [narrow(labels.join(separator), width)];
  }

  private actionLabel(action: WorkspaceAction, stacked: boolean): string {
    if (!stacked) return action;
    if (action === "submit") return "submit (ctrl-s)";
    if (action === "cancel") return "cancel (esc)";
    return "preview";
  }

  private previewLines(width: number): string[] {
    const first = this.draft.title.trim() === "" ? "title appears here" : this.draft.title.trim();
    const context = Object.keys(this.draft.context ?? {}).join(", ") || "no context selected";
    return [
      narrow(`# ${this.draft.kind}: ${first}`, width),
      narrow(`observed: ${this.draft.observed || "-"}`, width),
      narrow(`expected: ${this.draft.expected || "-"}`, width),
      narrow(`steps: ${this.draft.steps || "-"}`, width),
      narrow(`impact: ${this.draft.impact}`, width),
      narrow(`context: ${context}`, width),
    ];
  }

  private handleFieldPointer(field: WorkspaceField, intent: PointerIntent): void {
    this.focusIndex = FIELDS.indexOf(field);
    if (intent.kind === "scroll") {
      if (field === "kind") this.setKind(intent.delta);
      else if (field === "impact") this.setImpact(intent.delta);
      else if (field === "context")
        this.contextCursor = Math.max(
          0,
          Math.min(
            Math.max(0, this.availableContextKeys().length - 1),
            this.contextCursor + intent.delta,
          ),
        );
    }
    if (intent.kind === "dismiss") this.options.onDone(undefined);
    if (intent.kind === "activate") {
      if (field === "kind") this.setKind(1);
      else if (field === "impact") this.setImpact(1);
      else if (field === "context")
        this.toggleContext(this.availableContextKeys()[this.contextCursor]);
    }
  }

  private handleActionPointer(action: WorkspaceAction, intent: PointerIntent): void {
    if (intent.kind === "dismiss") {
      this.options.onDone(undefined);
      return;
    }
    if (intent.kind !== "activate") return;
    if (action === "preview") {
      this.preview();
      return;
    }
    if (action === "submit") {
      this.submit();
      return;
    }
    this.options.onDone(undefined);
  }

  private edit(field: DraftField, data: string): void {
    if (data !== "\u007f" && data !== "\b" && !printable(data)) return;
    const value =
      data === "\u007f" || data === "\b"
        ? [...this.draft[field]].slice(0, -1).join("")
        : `${this.draft[field]}${data}`;
    this.draft = { ...this.draft, [field]: value };
  }

  private setKind(direction: -1 | 1): void {
    this.draft = { ...this.draft, kind: cycle(REPORT_KINDS, this.draft.kind, direction) };
  }

  private setImpact(direction: -1 | 1): void {
    this.draft = { ...this.draft, impact: cycle(REPORT_IMPACTS, this.draft.impact, direction) };
  }

  /** The cursor walks only these, so a toggle always hits the row it is on. */
  private availableContextKeys(): SafeContextKey[] {
    return SAFE_CONTEXT_KEYS.filter((key) => this.options.context[key] !== undefined);
  }

  private toggleContext(key: SafeContextKey | undefined): void {
    if (key === undefined) return;
    const selected = new Set(Object.keys(this.draft.context ?? {}) as SafeContextKey[]);
    if (selected.has(key)) selected.delete(key);
    else selected.add(key);
    const context = selectSafeContext([...selected], this.options.context);
    this.draft = context === undefined ? omitContext(this.draft) : { ...this.draft, context };
  }

  private moveFocus(delta: -1 | 1): void {
    this.focusIndex = (this.focusIndex + delta + FIELDS.length) % FIELDS.length;
  }

  private submit(): void {
    const problems = validateDraft(this.draft);
    const secrets = screenDraftSecrets(this.draft);
    if (problems.length > 0) {
      const problem = problems[0];
      this.message =
        problem === undefined
          ? "complete required fields"
          : `${fieldLabel(problem.field)}: ${problem.message}`;
      return;
    }
    if (secrets.length > 0) {
      this.message = `${fieldLabel(secrets[0]?.field === "context" ? "context" : (secrets[0]?.field ?? "title"))}: remove likely credential`;
      return;
    }
    this.options.onDone(this.draft);
  }

  private preview(): void {
    const problems = validateDraft(this.draft);
    const secrets = screenDraftSecrets(this.draft);
    if (problems.length > 0) {
      const problem = problems[0];
      this.message =
        problem === undefined
          ? "complete required fields before preview"
          : `${fieldLabel(problem.field)}: ${problem.message}`;
      return;
    }
    if (secrets.length > 0) {
      this.message = `${fieldLabel(secrets[0]?.field === "context" ? "context" : (secrets[0]?.field ?? "title"))}: remove likely credential`;
      return;
    }
    this.message = "preview is ready · ctrl-s saves locally";
  }
}

function omitContext(draft: ReportDraft): ReportDraft {
  const { context: _context, ...withoutContext } = draft;
  return withoutContext;
}
