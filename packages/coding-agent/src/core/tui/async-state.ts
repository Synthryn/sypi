import type {
  CancelClaim,
  Component,
  PointerIntent,
  RenderContext,
  TuiInputEvent,
  TuiInputLayer,
} from "@synthryn/sypi-tui";
import { spinnerFrame } from "./progress.ts";
import { clampLines } from "./width.ts";

export type AsyncState<Value> =
  | { readonly status: "idle"; readonly message?: string }
  | {
      readonly status: "loading";
      readonly message?: string;
      readonly progress?: number;
      readonly tick?: number;
    }
  | { readonly status: "success"; readonly value: Value }
  | { readonly status: "error"; readonly message: string; readonly retryLabel?: string };

export interface AsyncStateTheme {
  readonly muted?: (text: string) => string;
  readonly loading?: (text: string) => string;
  readonly success?: (text: string) => string;
  readonly error?: (text: string) => string;
  readonly retry?: (text: string) => string;
}

export interface AsyncStateOptions<Value> {
  readonly state?: AsyncState<Value>;
  readonly renderSuccess?: (value: Value, width: number, context?: RenderContext) => string[];
  readonly onRetry?: () => void;
  readonly onCancel?: () => void;
  readonly theme?: AsyncStateTheme;
  readonly loadingLabel?: string;
}

function widthOf(value: number): number {
  return Number.isFinite(value) ? Math.max(1, Math.floor(value)) : 1;
}

function rowsOf(value: number): number {
  return Number.isFinite(value) ? Math.max(1, Math.floor(value)) : 1;
}

/** A deterministic state surface for idle, loading, success, and error paths. */
export class AsyncStateView<Value> implements Component {
  private state: AsyncState<Value>;
  private readonly renderSuccess:
    | ((value: Value, width: number, context?: RenderContext) => string[])
    | undefined;
  private readonly onRetry: (() => void) | undefined;
  private readonly onCancel: (() => void) | undefined;
  private readonly theme: AsyncStateTheme;
  private readonly loadingLabel: string;
  private readonly claim: CancelClaim;
  private readonly layer: TuiInputLayer;
  private disposed = false;

  constructor(options: AsyncStateOptions<Value>) {
    this.state = options.state ?? { status: "idle" };
    this.renderSuccess = options.renderSuccess;
    this.onRetry = options.onRetry;
    this.onCancel = options.onCancel;
    this.theme = options.theme ?? {};
    this.loadingLabel = options.loadingLabel ?? "working";
    this.claim = {
      rung: "focused-layer",
      isActive: (): boolean => !this.disposed && this.onCancel !== undefined,
      settle: (): void => this.onCancel?.(),
    };
    this.layer = {
      pointerPolicy: "full",
      handleInput: (event): void => this.handleEvent(event),
    };
  }

  get currentState(): AsyncState<Value> {
    return this.state;
  }

  get cancelClaim(): CancelClaim {
    return this.claim;
  }

  get inputLayer(): TuiInputLayer {
    return this.layer;
  }

  get pointerPolicy(): "full" {
    return "full";
  }

  setState(state: AsyncState<Value>): void {
    this.state = state;
  }

  handleInput(data: string): void {
    if (data === "\x1b" || data === "q") {
      this.onCancel?.();
      return;
    }
    if ((data === "r" || data === "\r" || data === "\n") && this.state.status === "error") {
      this.onRetry?.();
    }
  }

  render(width: number, context?: RenderContext): string[] {
    return this.renderRows(widthOf(width), undefined, context);
  }

  renderViewport(width: number, rows: number, context?: RenderContext): string[] {
    return this.renderRows(widthOf(width), rowsOf(rows), context);
  }

  invalidate(): void {}

  dispose(): void {
    this.disposed = true;
  }

  private renderRows(width: number, rows: number | undefined, context?: RenderContext): string[] {
    const state = this.state;
    let lines: string[];
    if (state.status === "success") {
      lines = this.renderSuccess?.(state.value, width, context) ?? [String(state.value)];
    } else if (state.status === "loading") {
      const progress =
        state.progress === undefined || !Number.isFinite(state.progress)
          ? ""
          : ` ${Math.max(0, Math.min(100, Math.floor(state.progress)))}%`;
      const label = state.message ?? this.loadingLabel;
      lines = [
        this.theme.loading?.(`${spinnerFrame(state.tick ?? 0)} ${label}${progress}`) ??
          `${spinnerFrame(state.tick ?? 0)} ${label}${progress}`,
      ];
    } else if (state.status === "error") {
      const message = this.theme.error?.(state.message) ?? state.message;
      const retry = state.retryLabel ?? "r retry · esc close";
      lines = [
        message,
        ...(this.onRetry === undefined ? [] : [this.theme.retry?.(retry) ?? retry]),
      ];
      context?.publish({
        id: "async-state-retry",
        column: 0,
        row: lines.length - 1,
        width,
        height: 1,
        clickOnly: true,
        handlePointer: (intent: PointerIntent): void => {
          if (intent.kind === "activate") this.onRetry?.();
        },
      });
    } else {
      const message = state.message ?? "ready";
      lines = [this.theme.muted?.(message) ?? message];
    }
    return clampLines(rows === undefined ? lines : lines.slice(0, rows), width);
  }

  private handleEvent(event: TuiInputEvent): void {
    if (event.type === "key") {
      this.handleInput(event.data);
      return;
    }
    if (event.action === "press" || event.action === "release") return;
  }
}
