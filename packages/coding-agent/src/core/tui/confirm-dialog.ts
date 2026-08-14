import {
  type CancelClaim,
  type PointerIntent,
  type PointerPolicy,
  type RenderContext,
  type TuiInputEvent,
  type TuiInputLayer,
  getKeybindings,
  wrapTextWithAnsi,
} from "@synthryn/sypi-tui";
import type { Theme, ThemeColor } from "../../modes/interactive/theme/theme.ts";
import { fitLine } from "./layout.ts";
import { modalComponent, type ModalComponent, type ModalSize } from "./modal.ts";
import { clampLines } from "./width.ts";

export type ConfirmDialogSeverity = "reversible" | "destructive" | "permission";
export type ConfirmDialogAction = "confirm" | "cancel";

export type ConfirmDialogResult<Value> =
  | { readonly action: "confirm"; readonly value: Value }
  | { readonly action: "cancel" };

export interface ConfirmDialogOptions<Value> {
  readonly title: string;
  readonly message: string;
  readonly details?: string | readonly string[];
  readonly severity: ConfirmDialogSeverity;
  readonly theme: Theme;
  readonly size?: ModalSize;
  readonly confirmLabel?: string;
  readonly cancelLabel?: string;
  readonly defaultAction?: ConfirmDialogAction;
  readonly confirmValue: Value;
  readonly confirmDisabled?: boolean | (() => boolean);
  readonly validate?: () => string | undefined;
  readonly onResult: (result: ConfirmDialogResult<Value>) => void;
}

const ACTIONS: readonly ConfirmDialogAction[] = ["cancel", "confirm"];

const SEVERITY_ROLE: Readonly<Record<ConfirmDialogSeverity, ThemeColor>> = {
  reversible: "success",
  destructive: "error",
  permission: "warning",
};

const SEVERITY_LABEL: Readonly<Record<ConfirmDialogSeverity, string>> = {
  reversible: "reversible change",
  destructive: "destructive action",
  permission: "permission request",
};

function dimension(value: number): number {
  return Number.isFinite(value) ? Math.max(1, Math.floor(value)) : 1;
}

function label(value: string | undefined, fallback: string): string {
  const normalized = value?.replace(/[\r\n]+/gu, " ").trim();
  return normalized === undefined || normalized === "" ? fallback : normalized;
}

function textLines(value: string | readonly string[] | undefined): string[] {
  if (value === undefined) return [];
  const values = typeof value === "string" ? [value] : value;
  return values.flatMap((entry) => entry.split(/\r?\n/gu));
}

function wrapLines(lines: readonly string[], width: number): string[] {
  return lines.flatMap((line) => (line === "" ? [""] : wrapTextWithAnsi(line, Math.max(1, width))));
}

function defaultAction(severity: ConfirmDialogSeverity): ConfirmDialogAction {
  return severity === "reversible" ? "confirm" : "cancel";
}

function legend(width: number): string[] {
  if (width >= 52) return ["tab/arrows · click/enter choose · esc/q cancel"];
  if (width >= 24) return ["tab/arrows/click · esc/q"];
  return ["click enter esc"];
}

class ConfirmDialogBody<Value> {
  readonly inputLayer: TuiInputLayer = {
    pointerPolicy: "full",
    handleInput: (event) => this.handleTypedInput(event),
  };
  readonly cancelClaim: CancelClaim = {
    rung: "request",
    isActive: () => !this.settled && !this.disposed,
    settle: () => this.cancel(),
  };

  private readonly options: ConfirmDialogOptions<Value>;
  private readonly confirmLabel: string;
  private readonly cancelLabel: string;
  private focusedAction: ConfirmDialogAction;
  private settled = false;
  private disposed = false;

  constructor(options: ConfirmDialogOptions<Value>) {
    this.options = options;
    this.confirmLabel = label(options.confirmLabel, "confirm");
    this.cancelLabel = label(options.cancelLabel, "cancel");
    const requested = options.defaultAction ?? defaultAction(options.severity);
    this.focusedAction =
      requested === "confirm" && this.confirmationIssue() !== undefined ? "cancel" : requested;
  }

  get pointerPolicy(): PointerPolicy {
    return this.inputLayer.pointerPolicy;
  }

  getFocusedAction(): ConfirmDialogAction {
    return this.focusedAction;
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
    if (
      data === "\t" ||
      data === "\x1b[B" ||
      data === "\x1b[C" ||
      keybindings.matches(data, "tui.select.down")
    ) {
      this.move(1);
      return;
    }
    if (
      data === "\x1b[Z" ||
      data === "\x1b[A" ||
      data === "\x1b[D" ||
      keybindings.matches(data, "tui.select.up")
    ) {
      this.move(-1);
      return;
    }
    if (data === "\r" || data === "\n" || keybindings.matches(data, "tui.select.confirm")) {
      this.activate(this.focusedAction);
      return;
    }
    if (data === "q" || data === "\x1b") this.cancel();
  }

  invalidate(): void {}

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
  }

  private handleTypedInput(event: TuiInputEvent): void {
    if (event.type === "key") this.handleInput(event.data);
  }

  private move(direction: -1 | 1): void {
    const current = ACTIONS.indexOf(this.focusedAction);
    const next = (current + direction + ACTIONS.length) % ACTIONS.length;
    this.focusedAction = ACTIONS[next] ?? "cancel";
  }

  private confirmationIssue(): string | undefined {
    const disabled =
      typeof this.options.confirmDisabled === "function"
        ? this.options.confirmDisabled()
        : (this.options.confirmDisabled ?? false);
    if (disabled) return "confirmation unavailable";
    const validation = this.options.validate?.()?.trim();
    return validation === "" ? undefined : validation;
  }

  private activate(action: ConfirmDialogAction): void {
    if (action === "cancel") {
      this.cancel();
      return;
    }
    if (this.confirmationIssue() !== undefined) return;
    this.settle({ action: "confirm", value: this.options.confirmValue });
  }

  private cancel(): void {
    this.settle({ action: "cancel" });
  }

  private settle(result: ConfirmDialogResult<Value>): void {
    if (this.settled || this.disposed) return;
    this.settled = true;
    this.options.onResult(result);
  }

  private renderRows(width: number, rows: number | undefined, context?: RenderContext): string[] {
    const columns = dimension(width);
    const issue = this.confirmationIssue();
    const actions = rows === 1 ? [this.focusedAction] : ACTIONS;
    const contentBudget = rows === undefined ? undefined : Math.max(0, rows - actions.length);
    const content = this.renderContent(columns, issue);
    const visibleContent = contentBudget === undefined ? content : content.slice(0, contentBudget);
    const actionRows = actions.map((action, index) => {
      const row = visibleContent.length + index;
      this.publishAction(context, action, row, columns);
      return this.renderAction(action, columns, issue !== undefined);
    });
    return clampLines([...visibleContent, ...actionRows], columns);
  }

  private renderContent(width: number, issue: string | undefined): string[] {
    const severityRole = SEVERITY_ROLE[this.options.severity];
    const severity = this.options.theme.fg(
      severityRole,
      this.options.theme.bold(`[${SEVERITY_LABEL[this.options.severity]}]`),
    );
    const message = wrapLines(textLines(this.options.message), width).map((line) =>
      this.options.theme.fg("text", line),
    );
    const details = wrapLines(textLines(this.options.details), width).map((line) =>
      this.options.theme.fg("muted", line),
    );
    const problem =
      issue === undefined
        ? []
        : wrapLines([issue], width).map((line) => this.options.theme.fg("warning", line));
    return [severity, ...message, ...details, ...problem];
  }

  private renderAction(
    action: ConfirmDialogAction,
    width: number,
    confirmationBlocked: boolean,
  ): string {
    const focused = action === this.focusedAction;
    const disabled = action === "confirm" && confirmationBlocked;
    const actionLabel = action === "confirm" ? this.confirmLabel : this.cancelLabel;
    const suffix = disabled ? " (disabled)" : "";
    const marker = focused ? "> " : "  ";
    const raw = fitLine(`${marker}[${actionLabel}]${suffix}`, width);
    if (disabled) return this.options.theme.fg("dim", raw);
    if (!focused) return this.options.theme.fg("muted", raw);
    const role = action === "confirm" ? SEVERITY_ROLE[this.options.severity] : "accent";
    const foreground = this.options.theme.fg(role, this.options.theme.bold(raw));
    return this.options.theme.bg("selectedBg", foreground);
  }

  private publishAction(
    context: RenderContext | undefined,
    action: ConfirmDialogAction,
    row: number,
    width: number,
  ): void {
    context?.publish({
      id: `confirm-dialog-action-${action}`,
      column: 0,
      row,
      width,
      height: 1,
      activateOnRelease: true,
      handlePointer: (intent) => this.handlePointer(action, intent),
    });
  }

  private handlePointer(action: ConfirmDialogAction, intent: PointerIntent): void {
    if (intent.copyMode || this.settled || this.disposed) return;
    if (intent.kind === "hover") {
      this.focusedAction = action;
      return;
    }
    if (intent.kind === "activate") {
      this.focusedAction = action;
      this.activate(action);
      return;
    }
    if (intent.kind === "dismiss") {
      this.cancel();
      return;
    }
    if (intent.kind === "scroll") this.move(intent.delta);
  }
}

/** A modal confirmation with typed settlement and shared TUI interaction semantics. */
export class ConfirmDialog<Value> implements ModalComponent {
  private readonly body: ConfirmDialogBody<Value>;
  private readonly modal: ModalComponent;

  constructor(options: ConfirmDialogOptions<Value>) {
    this.body = new ConfirmDialogBody(options);
    this.modal = modalComponent(this.body, {
      title: options.title,
      theme: options.theme,
      ...(options.size === undefined ? {} : { size: options.size }),
      legend,
    });
  }

  get cancelClaim(): CancelClaim {
    return this.body.cancelClaim;
  }

  get inputLayer(): TuiInputLayer {
    return this.body.inputLayer;
  }

  get pointerPolicy(): PointerPolicy {
    return this.body.pointerPolicy;
  }

  getFocusedAction(): ConfirmDialogAction {
    return this.body.getFocusedAction();
  }

  render(width: number, context?: RenderContext): string[] {
    return this.modal.render(width, context);
  }

  renderViewport(width: number, rows: number, context?: RenderContext): string[] {
    return this.modal.renderViewport(width, rows, context);
  }

  handleInput(data: string): void {
    this.modal.handleInput?.(data);
  }

  invalidate(): void {
    this.modal.invalidate();
  }

  dispose(): void {
    this.modal.dispose?.();
  }
}
