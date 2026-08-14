import {
  type CancelClaim,
  type Component,
  type Focusable,
  Input,
  type PointerIntent,
  type PointerPolicy,
  type RenderContext,
  type TuiInputEvent,
  type TuiInputLayer,
  getKeybindings,
  visibleWidth,
  wrapTextWithAnsi,
} from "@synthryn/sypi-tui";
import type { ThemeColor } from "../../modes/interactive/theme/theme.ts";
import type { BoundTheme } from "./span.ts";
import { clampLines } from "./width.ts";

export type TextPromptFocus = "input" | "submit" | "cancel";

export interface TextPromptStatus {
  readonly message: string;
  readonly tone?: ThemeColor;
}

export type TextPromptStatusValue = string | TextPromptStatus;

export interface TextPromptOptions {
  readonly theme: BoundTheme;
  readonly initialValue?: string;
  readonly placeholder?: string;
  readonly status?: TextPromptStatusValue;
  readonly validate?: (value: string) => string | undefined;
  readonly submitLabel?: string;
  readonly cancelLabel?: string;
  readonly regionIdPrefix?: string;
  readonly requestRender?: () => void;
  readonly onChange?: (value: string) => void;
  readonly onSubmit: (value: string) => void;
  readonly onCancel: () => void;
}

interface ActionRow {
  readonly action: Exclude<TextPromptFocus, "input">;
  readonly combined: boolean;
  readonly line: string;
  readonly rawWidth: number;
}

function dimension(value: number): number {
  return Number.isFinite(value) ? Math.max(1, Math.floor(value)) : 1;
}

function label(value: string | undefined, fallback: string): string {
  const normalized = value?.replace(/[\r\n]+/gu, " ").trim();
  return normalized === undefined || normalized === "" ? fallback : normalized;
}

function singleLineValue(value: string): string {
  let result = "";
  for (const character of value.replace(/\r\n/gu, "\n").replace(/\t/gu, "    ")) {
    const code = character.charCodeAt(0);
    if (character === "\r" || character === "\n") {
      result += " ";
    } else if (code >= 32 && code !== 127 && (code < 128 || code > 159)) {
      result += character;
    }
  }
  return result;
}

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message.trim() !== "") return error.message;
  return "invalid value";
}

function statusValue(status: TextPromptStatusValue | undefined): TextPromptStatus | undefined {
  if (status === undefined) return undefined;
  if (typeof status === "string") return status.trim() === "" ? undefined : { message: status };
  return status.message.trim() === "" ? undefined : status;
}

/** A focused single-line prompt with typed settlement and pointer-complete actions. */
export class TextPrompt implements Component, Focusable {
  readonly inputLayer: TuiInputLayer = {
    pointerPolicy: "full",
    handleInput: (event) => this.handleTypedInput(event),
  };
  readonly cancelClaim: CancelClaim = {
    rung: "request",
    isActive: () => !this.settled && !this.disposed,
    settle: () => this.cancel(),
  };

  private readonly options: TextPromptOptions;
  private readonly input = new Input();
  private readonly submitLabel: string;
  private readonly cancelLabel: string;
  private readonly regionIdPrefix: string;
  private currentStatus: TextPromptStatusValue | undefined;
  private issue: string | undefined;
  private focusTarget: TextPromptFocus = "input";
  private hasFocus = true;
  private settled = false;
  private disposed = false;

  constructor(options: TextPromptOptions) {
    this.options = options;
    this.submitLabel = label(options.submitLabel, "submit");
    this.cancelLabel = label(options.cancelLabel, "cancel");
    this.regionIdPrefix = label(options.regionIdPrefix, "text-prompt").replace(/\s+/gu, "-");
    this.currentStatus = options.status;
    this.input.onSubmit = (value): void => this.submit(value);
    this.input.onEscape = (): void => this.cancel();
    this.setInputValue(options.initialValue ?? "");
    this.syncFocus();
  }

  get focused(): boolean {
    return this.hasFocus;
  }

  set focused(value: boolean) {
    this.hasFocus = value;
    this.syncFocus();
  }

  get pointerPolicy(): PointerPolicy {
    return this.inputLayer.pointerPolicy;
  }

  getValue(): string {
    return this.input.getValue();
  }

  getFocusTarget(): TextPromptFocus {
    return this.focusTarget;
  }

  setValue(value: string): void {
    if (this.disposed) return;
    const previous = this.input.getValue();
    this.setInputValue(value);
    this.issue = undefined;
    const next = this.input.getValue();
    if (next !== previous) this.options.onChange?.(next);
    this.requestRender();
  }

  setStatus(status: TextPromptStatusValue | undefined): void {
    if (this.disposed) return;
    this.currentStatus = status;
    this.requestRender();
  }

  render(width: number, context?: RenderContext): string[] {
    return this.renderRows(width, undefined, context);
  }

  renderViewport(width: number, rows: number, context?: RenderContext): string[] {
    return this.renderRows(width, dimension(rows), context);
  }

  handleInput(data: string): void {
    if (this.settled || this.disposed) return;
    const keybindings = getKeybindings();
    if (data === "\t" || data === "\x1b[Z") {
      this.moveFocus(data === "\t" ? 1 : -1);
      return;
    }
    if (this.focusTarget !== "input") {
      if (keybindings.matches(data, "tui.select.cancel")) {
        this.cancel();
        return;
      }
      if (keybindings.matches(data, "tui.select.confirm") || data === "\n") {
        this.activate(this.focusTarget);
        return;
      }
      if (
        keybindings.matches(data, "tui.select.up") ||
        keybindings.matches(data, "tui.select.down") ||
        data === "\x1b[D" ||
        data === "\x1b[C"
      ) {
        this.moveFocus(keybindings.matches(data, "tui.select.up") || data === "\x1b[D" ? -1 : 1);
        return;
      }
      this.setFocus("input");
    }
    const previous = this.input.getValue();
    this.input.handleInput(data);
    const next = this.input.getValue();
    if (next !== previous) {
      this.issue = undefined;
      this.options.onChange?.(next);
    }
    this.requestRender();
  }

  invalidate(): void {
    this.input.invalidate();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.input.focused = false;
  }

  private setInputValue(value: string): void {
    this.input.setValue(singleLineValue(value));
    this.input.handleInput("\x05");
  }

  private handleTypedInput(event: TuiInputEvent): void {
    if (event.type === "key") this.handleInput(event.data);
  }

  private moveFocus(delta: -1 | 1): void {
    const targets: readonly TextPromptFocus[] = ["input", "submit", "cancel"];
    const current = targets.indexOf(this.focusTarget);
    const next = (current + delta + targets.length) % targets.length;
    this.setFocus(targets[next] ?? "input");
  }

  private setFocus(target: TextPromptFocus, takeFocus = false): void {
    const nextHasFocus = takeFocus ? true : this.hasFocus;
    if (this.focusTarget === target && this.hasFocus === nextHasFocus) return;
    this.focusTarget = target;
    this.hasFocus = nextHasFocus;
    this.syncFocus();
    this.requestRender();
  }

  private syncFocus(): void {
    this.input.focused = this.hasFocus && this.focusTarget === "input";
  }

  private activate(target: Exclude<TextPromptFocus, "input">): void {
    if (target === "submit") this.submit(this.input.getValue());
    else this.cancel();
  }

  private validationIssue(value: string): string | undefined {
    try {
      const issue = this.options.validate?.(value);
      return issue === undefined || issue.trim() === "" ? undefined : issue;
    } catch (error: unknown) {
      return errorMessage(error);
    }
  }

  private submit(value: string): void {
    if (this.settled || this.disposed) return;
    this.issue = this.validationIssue(value);
    if (this.issue !== undefined) {
      this.setFocus("input");
      this.requestRender();
      return;
    }
    this.settled = true;
    this.options.onSubmit(value);
  }

  private cancel(): void {
    if (this.settled || this.disposed) return;
    this.settled = true;
    this.options.onCancel();
  }

  private feedback(): TextPromptStatus | undefined {
    if (this.issue !== undefined) return { message: this.issue, tone: "error" };
    const status = statusValue(this.currentStatus);
    if (status !== undefined) return status;
    if (this.input.getValue() !== "" || this.options.placeholder === undefined) return undefined;
    return { message: this.options.placeholder, tone: "muted" };
  }

  private feedbackLines(width: number): string[] {
    const feedback = this.feedback();
    if (feedback === undefined) return [];
    const tone = feedback.tone ?? "muted";
    return feedback.message
      .split(/\r?\n/gu)
      .flatMap((line) => (line === "" ? [""] : wrapTextWithAnsi(line, width)))
      .map((line) => this.options.theme.fg(tone, line));
  }

  private actionRows(width: number): ActionRow[] {
    const submitRaw = `${this.focusTarget === "submit" ? ">" : " "}[${this.submitLabel}]`;
    const cancelRaw = `${this.focusTarget === "cancel" ? ">" : " "}[${this.cancelLabel}]`;
    const submit = this.styleAction("submit", submitRaw);
    const cancel = this.styleAction("cancel", cancelRaw);
    const combinedWidth = visibleWidth(submitRaw) + 1 + visibleWidth(cancelRaw);
    if (combinedWidth <= width) {
      return [
        {
          action: "submit",
          combined: true,
          line: `${submit} ${cancel}`,
          rawWidth: combinedWidth,
        },
      ];
    }
    return [
      { action: "submit", combined: false, line: submit, rawWidth: visibleWidth(submitRaw) },
      { action: "cancel", combined: false, line: cancel, rawWidth: visibleWidth(cancelRaw) },
    ];
  }

  private styleAction(action: Exclude<TextPromptFocus, "input">, value: string): string {
    if (this.focusTarget === action) {
      return this.options.theme.fg("accent", this.options.theme.bold(value));
    }
    return this.options.theme.fg("muted", value);
  }

  private renderRows(width: number, rows: number | undefined, context?: RenderContext): string[] {
    const columns = dimension(width);
    const input = clampLines(this.input.render(columns), columns)[0] ?? "";
    const actions = this.actionRows(columns);
    const actionBudget = rows === undefined ? actions.length : Math.max(0, rows - 1);
    const visibleActions = actions.slice(0, actionBudget);
    const feedbackBudget =
      rows === undefined ? undefined : Math.max(0, rows - 1 - visibleActions.length);
    const feedback = this.feedbackLines(columns);
    const visibleFeedback =
      feedbackBudget === undefined ? feedback : feedback.slice(0, feedbackBudget);
    const actionStart = 1 + visibleFeedback.length;

    this.publishInput(context, columns);
    for (const [index, action] of visibleActions.entries()) {
      this.publishAction(context, action, actionStart + index, columns);
    }

    const lines = [input, ...visibleFeedback, ...visibleActions.map((action) => action.line)];
    return clampLines(rows === undefined ? lines : lines.slice(0, rows), columns);
  }

  private publishInput(context: RenderContext | undefined, width: number): void {
    context?.publish({
      id: `${this.regionIdPrefix}-input`,
      column: 0,
      row: 0,
      width,
      height: 1,
      activateOnRelease: true,
      handlePointer: (intent) => this.handlePointer("input", intent),
    });
  }

  private publishAction(
    context: RenderContext | undefined,
    row: ActionRow,
    line: number,
    width: number,
  ): void {
    if (row.combined) {
      const submitWidth = Math.min(width, visibleWidth(` [${this.submitLabel}]`));
      const cancelColumn = submitWidth + 1;
      context?.publish({
        id: `${this.regionIdPrefix}-submit`,
        column: 0,
        row: line,
        width: Math.max(1, submitWidth),
        height: 1,
        activateOnRelease: true,
        handlePointer: (intent) => this.handlePointer("submit", intent),
      });
      if (cancelColumn < width) {
        context?.publish({
          id: `${this.regionIdPrefix}-cancel`,
          column: cancelColumn,
          row: line,
          width: Math.max(
            1,
            Math.min(width - cancelColumn, visibleWidth(` [${this.cancelLabel}]`)),
          ),
          height: 1,
          activateOnRelease: true,
          handlePointer: (intent) => this.handlePointer("cancel", intent),
        });
      }
      return;
    }
    context?.publish({
      id: `${this.regionIdPrefix}-${row.action}`,
      column: 0,
      row: line,
      width: Math.max(1, Math.min(width, row.rawWidth)),
      height: 1,
      activateOnRelease: true,
      handlePointer: (intent) => this.handlePointer(row.action, intent),
    });
  }

  private handlePointer(target: TextPromptFocus, intent: PointerIntent): void {
    if (intent.copyMode || this.settled || this.disposed) return;
    if (intent.kind === "dismiss") {
      this.cancel();
      return;
    }
    if (intent.kind === "drag" || intent.kind === "scroll") return;
    this.setFocus(target, true);
    if (intent.kind === "activate" && target !== "input") this.activate(target);
  }

  private requestRender(): void {
    if (!this.disposed) this.options.requestRender?.();
  }
}

export { TextPrompt as TextInput };
export type TextInputOptions = TextPromptOptions;
