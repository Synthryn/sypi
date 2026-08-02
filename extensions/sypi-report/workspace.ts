/**
 * sypi-report/workspace — responsive editor for private structured reports.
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
import { truncateToWidth, visibleWidth } from "@synthryn/sypi-tui";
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
} from "./model.ts";

const COMPACT_COLUMNS = 80;
const WIDE_COLUMNS = 160;
const FIELDS = ["kind", "title", "observed", "expected", "steps", "impact", "context"] as const;
type WorkspaceField = (typeof FIELDS)[number];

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

function padded(text: string, width: number): string {
  return `${text}${" ".repeat(Math.max(0, width - visibleWidth(text)))}`;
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

function cycle<T>(items: readonly T[], value: T, direction: -1 | 1): T {
  const index = Math.max(0, items.indexOf(value));
  return items[(index + direction + items.length) % items.length] ?? value;
}

/** Original report editor; caller owns persistence and clipboard effects. */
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
    const preview = this.previewLines(available);
    if (available < COMPACT_COLUMNS) return this.renderDrillDown(available, context);
    if (available < WIDE_COLUMNS) return this.renderCompact(available, context, preview);
    return this.renderWide(available, context);
  }

  handleInput(data: string): void {
    if (data === "\u001b") {
      this.options.onDone(undefined);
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
    if (data === "\r" || data === "\n") {
      this.submit();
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
        this.contextCursor = Math.min(SAFE_CONTEXT_KEYS.length - 1, this.contextCursor + 1);
      if (data === " ") this.toggleContext(SAFE_CONTEXT_KEYS[this.contextCursor] ?? "platform");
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

  private renderDrillDown(width: number, context: RenderContext | undefined): string[] {
    const field = this.focus;
    const line = this.fieldLine(field, width);
    context?.publish({
      id: `report-field:${field}`,
      column: 0,
      row: 2,
      width,
      height: 1,
      handlePointer: (intent) => this.handleFieldPointer(field, intent),
    });
    return [
      narrow(this.options.theme.accent(`report / ${fieldLabel(field)}`), width),
      narrow(this.options.theme.muted("tab fields · enter save · esc back"), width),
      line,
      ...this.previewLines(width).slice(0, 4),
      narrow(this.options.theme.muted(this.message ?? "draft stays local until saved"), width),
    ];
  }

  private renderCompact(
    width: number,
    context: RenderContext | undefined,
    preview: readonly string[],
  ): string[] {
    const formWidth = Math.max(20, Math.floor((width - 3) * 0.58));
    const detailWidth = Math.max(16, width - formWidth - 3);
    const form = this.formLines(formWidth, context?.offset(1));
    const detail = [this.options.theme.accent("preview"), ...preview];
    return [
      narrow(this.options.theme.accent("report draft"), width),
      ...joinColumns(form, detail, formWidth, detailWidth),
      narrow(
        this.options.theme.muted(this.message ?? "tab fields · enter save · esc cancel"),
        width,
      ),
    ];
  }

  private renderWide(width: number, context: RenderContext | undefined): string[] {
    const railWidth = 23;
    const formWidth = Math.max(40, Math.floor((width - railWidth - 6) * 0.52));
    const previewWidth = Math.max(30, width - railWidth - formWidth - 6);
    const rail = this.railLines(railWidth, context?.offset(1));
    const form = this.formLines(formWidth, context?.offset(1, railWidth + 3));
    const detail = [
      this.options.theme.accent("markdown preview"),
      ...this.previewLines(previewWidth),
    ];
    return [
      narrow(this.options.theme.accent("report draft · local only"), width),
      ...joinThreeColumns(rail, form, detail, railWidth, formWidth, previewWidth),
      narrow(
        this.options.theme.muted(
          this.message ?? "tab fields · arrows choose · enter save · esc cancel",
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
    if (intent.kind === "scroll") this.moveFocus(intent.delta);
    if (intent.kind === "dismiss") this.options.onDone(undefined);
    if (intent.kind === "activate" && field === "context") {
      this.toggleContext(SAFE_CONTEXT_KEYS[this.contextCursor] ?? "platform");
    }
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

  private toggleContext(key: SafeContextKey): void {
    const available =
      this.options.context[key] === undefined
        ? (SAFE_CONTEXT_KEYS.find((candidate) => this.options.context[candidate] !== undefined) ??
          key)
        : key;
    const selected = new Set(Object.keys(this.draft.context ?? {}) as SafeContextKey[]);
    if (selected.has(available)) selected.delete(available);
    else selected.add(available);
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
}

function omitContext(draft: ReportDraft): ReportDraft {
  const { context: _context, ...withoutContext } = draft;
  return withoutContext;
}

function joinColumns(
  left: readonly string[],
  right: readonly string[],
  leftWidth: number,
  rightWidth: number,
): string[] {
  const count = Math.max(left.length, right.length);
  return Array.from(
    { length: count },
    (_, index) =>
      `${padded(left[index] ?? "", leftWidth)} │ ${narrow(right[index] ?? "", rightWidth)}`,
  );
}

function joinThreeColumns(
  rail: readonly string[],
  form: readonly string[],
  preview: readonly string[],
  railWidth: number,
  formWidth: number,
  previewWidth: number,
): string[] {
  const count = Math.max(rail.length, form.length, preview.length);
  return Array.from(
    { length: count },
    (_, index) =>
      `${padded(rail[index] ?? "", railWidth)} │ ${padded(form[index] ?? "", formWidth)} │ ${narrow(preview[index] ?? "", previewWidth)}`,
  );
}
