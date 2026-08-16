import {
  type CancelClaim,
  type Component,
  getKeybindings,
  type PointerIntent,
  type PointerPolicy,
  type RenderContext,
  type SelectItem,
  type SelectListTheme,
  type TuiInputEvent,
  type TuiInputLayer,
  wrapTextWithAnsi,
} from "@synthryn/sypi-tui";

import type { Theme } from "../../modes/interactive/theme/theme.ts";
import type { ExtensionContext } from "../extensions/types.ts";
import { card } from "./card.ts";
import type { LineBuilder } from "./component.ts";
import {
  ConfirmDialog,
  type ConfirmDialogAction,
  type ConfirmDialogResult,
  type ConfirmDialogSeverity,
} from "./confirm-dialog.ts";
import { modalOverlayOptions, type ModalSize } from "./overlay.ts";
import { forwardInteractionContracts } from "./interaction.ts";
import { Picker } from "./picker.ts";
import { bindTheme, span, type BoundTheme } from "./span.ts";
import { TextPrompt } from "./text-prompt.ts";

export type BoardHeight = "anchored" | "full" | "centered";

export interface BoardHost {
  readonly requestRender: () => void;
  readonly theme: BoundTheme;
  /** The board's colouring function, already bound — root-board parity accessor. */
  readonly fg: BoundTheme["fg"];
  /** Bold styling, already bound — pairs with `fg` for board styles. */
  readonly bold: BoundTheme["bold"];
}

export interface BoardOptions {
  readonly height?: BoardHeight;
  readonly title?: string;
  /** Semantic footprint for centered boards; medium is the compatibility default. */
  readonly size?: ModalSize;
  /**
   * Optional key-legend row. Anchored/full render it below the content;
   * `"centered"` draws it as the frame's bottom-rule footer. Absent on a
   * centered board, the frame keeps its default hint.
   */
  readonly legend?: LineBuilder;
}

export type BoardBuild<T> = (done: (value: T) => void, host: BoardHost) => Component;

/**
 * Host-routing options: providing `cancelValue` routes the board through the
 * host's `runBoard` lifecycle (framed TUI, dialog, or headless) when the host
 * exposes it; absent, the board mounts through `ui.custom` unchanged.
 */
export interface BoardRouteOptions<T> {
  /** Value a cancelled board resolves; also the default dialog/headless result. */
  readonly cancelValue?: () => T;
  /** Non-TUI dialog fallback (defaults to resolving `cancelValue`). */
  readonly dialog?: () => Promise<T>;
  /** Headless fallback (defaults to `cancelValue`). */
  readonly headless?: () => T | Promise<T>;
}

function hostFor(
  tui: { requestRender(): void },
  theme: Parameters<typeof bindTheme>[0],
): BoardHost {
  const bound = bindTheme(theme);
  return {
    requestRender: (): void => tui.requestRender(),
    theme: bound,
    fg: bound.fg,
    bold: bound.bold,
  };
}

/** Forward interaction contracts while leaving rendering and ownership local. */
function forwardComponent(outer: Component, inner: Component): void {
  forwardInteractionContracts(outer, inner);
  if (inner.handleInput !== undefined) {
    outer.handleInput = (data: string): void => inner.handleInput?.(data);
  }
  if (inner.dispose !== undefined) outer.dispose = (): void => inner.dispose?.();
}

function frame(
  inner: Component,
  title: string,
  theme: BoundTheme,
  legend: LineBuilder | undefined,
): Component {
  const defaultHint = "↑↓/wheel move · enter/click select · q/esc close";
  const framed: Component = {
    // Card body rows start at row 1 (title border is row 0) and column 2
    // (the `│ ` prefix), so pointer regions shift by that frame chrome.
    render: (width: number, context?: RenderContext): string[] => {
      const legendText = legend?.(Math.max(1, width - 4))[0];
      const hint = legendText === undefined ? defaultHint : legendText;
      return card({
        title: span("accent", title),
        body: inner.render(Math.max(1, width - 6), context?.offset(1, 2)),
        theme,
        ...(hint === "" ? {} : { hint }),
      })(width);
    },
    renderViewport: (width: number, rows: number, context?: RenderContext): string[] => {
      const available = Math.max(1, Number.isFinite(width) ? Math.floor(width) : 1);
      const budget = Math.max(0, Number.isFinite(rows) ? Math.floor(rows) : 0);
      const legendText = legend?.(Math.max(1, available - 4))[0];
      const hint = legendText === undefined ? defaultHint : legendText;
      return card({
        title: span("accent", title),
        body:
          budget <= 2
            ? []
            : (inner.renderViewport?.(
                Math.max(1, available - 6),
                budget - 2,
                context?.offset(1, 2),
              ) ?? inner.render(Math.max(1, available - 6), context?.offset(1, 2))),
        theme,
        ...(hint === "" ? {} : { hint }),
      })(available).slice(0, budget);
    },
    invalidate: (): void => inner.invalidate(),
  };
  forwardComponent(framed, inner);
  return framed;
}

/**
 * Wrap an anchored/full board in the optional legend row, mirroring the root
 * board's chrome: legend below the content plus the anchored trailing
 * separator. No legend — the inner board renders unchanged (back-compat).
 */
function boardWithLegend(inner: Component, options: BoardOptions): Component {
  const legend = options.legend;
  if (legend === undefined) return inner;
  const anchored = (options.height ?? "anchored") === "anchored";
  const wrapped: Component = {
    render: (width: number, context?: RenderContext): string[] => [
      ...inner.render(width, context),
      ...legend(width),
      ...(anchored ? [""] : []),
    ],
    renderViewport: (width: number, rows: number, context?: RenderContext): string[] => {
      const legendLines = legend(width);
      const trailingRows = legendLines.length + (anchored ? 1 : 0);
      const bodyRows = Math.max(0, Math.floor(rows) - trailingRows);
      const body = inner.renderViewport?.(width, bodyRows, context) ?? inner.render(width, context);
      return [...body, ...legendLines, ...(anchored ? [""] : [])].slice(0, Math.max(0, rows));
    },
    invalidate: (): void => inner.invalidate(),
  };
  forwardComponent(wrapped, inner);
  return wrapped;
}

/**
 * Mount a package-owned interactive surface. Centered boards use the host
 * overlay as a centered card modal; anchored/full surfaces replace the editor
 * without duplicating host lifecycle policy in extensions. With `cancelValue`
 * set, a host that exposes `runBoard` routes the board through its framed
 * TUI/dialog/headless lifecycle instead.
 */
export function mountBoard<T>(
  ctx: Pick<ExtensionContext, "ui">,
  build: BoardBuild<T>,
  options: BoardOptions & BoardRouteOptions<T> = {},
): Promise<T> {
  const { cancelValue } = options;
  if (cancelValue !== undefined && typeof ctx.ui.runBoard === "function") {
    return ctx.ui
      .runBoard<T>({
        factory: (tui, theme, _keybindings, done) => build(done, hostFor(tui, theme)),
        frame: {
          title: options.title ?? "sypi",
          size: options.size ?? "medium",
          ...(options.legend === undefined ? {} : { legend: options.legend }),
          cancelValue,
        },
        dialog: options.dialog ?? (async (): Promise<T> => cancelValue()),
        headless: options.headless ?? cancelValue,
      })
      .then((run) => run.value);
  }
  const centered = options.height === "centered";
  return ctx.ui.custom<T>(
    (tui, theme, _keybindings, done) => {
      const host = hostFor(tui, theme);
      const inner = build(done, host);
      return centered
        ? frame(inner, options.title ?? "sypi", host.theme, options.legend)
        : boardWithLegend(inner, options);
    },
    centered
      ? {
          overlay: true,
          overlayOptions: (): ReturnType<typeof modalOverlayOptions> =>
            modalOverlayOptions(options.size ?? "medium", {
              columns: process.stdout.columns,
              rows: process.stdout.rows,
            }),
        }
      : { overlay: false },
  );
}

export interface InputStep {
  readonly kind: "input";
  readonly key: string;
  readonly title: string;
  readonly initialValue?: string;
  readonly placeholder?: string;
  readonly validate?: (value: string) => string | undefined;
}

export interface PickStep {
  readonly kind: "pick";
  readonly key: string;
  readonly title: string;
  readonly items: readonly SelectItem[];
}

export interface ConfirmStep {
  readonly kind: "confirm";
  readonly key: string;
  readonly title: string;
  readonly message?: string;
  readonly yes?: string;
  readonly no?: string;
}

export type FormStep = InputStep | PickStep | ConfirmStep;

export type FormResult =
  | { readonly aborted: true }
  | { readonly aborted: false; readonly values: Record<string, string> };

function pickerComponent(
  items: readonly SelectItem[],
  theme: SelectListTheme | undefined,
  done: (value: string | undefined) => void,
): Component {
  return new Picker({
    items,
    maxVisibleRows: 13,
    legend: false,
    ...(theme === undefined ? {} : { theme }),
    onSelect: (selection): void => done(selection.value),
    onCancel: (): void => done(undefined),
  });
}

const PERMISSION_BOARD_LEGEND = "up/down/wheel move · enter/click select · esc close";

/** Show an authority prompt in the same centered board family as other choices. */
export function permissionRequestBoard(
  ctx: Pick<ExtensionContext, "ui">,
  title: string,
  options: readonly string[],
): Promise<string | undefined> {
  return mountBoard<string | undefined>(
    ctx,
    (done, host) => {
      const picker = new Picker({
        items: options.map((value) => ({ value, label: value })),
        maxVisibleRows: 13,
        legend: false,
        theme: {
          selectedPrefix: (text: string): string => host.fg("accent", text),
          selectedText: (text: string): string => host.fg("accent", text),
          description: (text: string): string => host.fg("muted", text),
          scrollInfo: (text: string): string => host.fg("muted", text),
          noMatch: (text: string): string => host.fg("muted", text),
        },
        onSelect: (selection): void => done(selection.value),
        onCancel: (): void => done(undefined),
      });
      return {
        render: (width: number, context?: RenderContext): string[] => {
          const message = title
            .split(/\r?\n/u)
            .flatMap((line) => (line === "" ? [""] : wrapTextWithAnsi(line, Math.max(1, width))));
          return [
            ...message.map((line) => host.fg("text", line)),
            "",
            ...picker.render(width, context?.offset(0, message.length + 1)),
          ];
        },
        invalidate: (): void => picker.invalidate(),
        handleInput: (data: string): void => picker.handleInput(data),
        cancelClaim: picker.cancelClaim,
        inputLayer: picker.inputLayer,
        pointerPolicy: picker.pointerPolicy,
      };
    },
    {
      height: "centered",
      title: "tool request",
      legend: (): string[] => [PERMISSION_BOARD_LEGEND],
      cancelValue: (): string | undefined => undefined,
    },
  );
}

/** Select one item with the same selection semantics for mouse and keyboard. */
export function pickValue(
  ctx: Pick<ExtensionContext, "ui">,
  items: readonly SelectItem[],
  theme?: SelectListTheme,
  height: BoardHeight = "anchored",
  legend?: LineBuilder,
): Promise<string | undefined> {
  return mountBoard<string | undefined>(ctx, (done) => pickerComponent(items, theme, done), {
    height,
    ...(legend === undefined ? {} : { legend }),
  });
}

/**
 * Legend for a centered text step. A wrapped `Input` binds only enter and esc;
 * every other key types, so the list legend's `q` would insert a character
 * instead of closing.
 */
export const INPUT_STEP_HINT = "enter submit · esc close";

function centeredInput(
  ctx: Pick<ExtensionContext, "ui">,
  step: InputStep,
): Promise<string | undefined> {
  return mountBoard<string | undefined>(
    ctx,
    (done, host) =>
      new TextPrompt({
        theme: host.theme,
        ...(step.initialValue === undefined ? {} : { initialValue: step.initialValue }),
        ...(step.placeholder === undefined ? {} : { placeholder: step.placeholder }),
        ...(step.validate === undefined ? {} : { validate: step.validate }),
        requestRender: host.requestRender,
        onSubmit: done,
        onCancel: (): void => done(undefined),
      }),
    { height: "centered", title: step.title, legend: () => [INPUT_STEP_HINT] },
  );
}

async function runInput(
  ctx: Pick<ExtensionContext, "ui">,
  step: InputStep,
  height: BoardHeight,
): Promise<string | undefined> {
  if (height === "centered") return centeredInput(ctx, step);
  let title = step.title;
  for (;;) {
    const value = await ctx.ui.input(title, step.placeholder);
    if (value === undefined) return undefined;
    const issue = step.validate?.(value);
    if (issue === undefined) return value;
    title = `${step.title} - ${issue}`;
  }
}

export interface RunConfirmOptions<Value> {
  readonly title: string;
  readonly message: string;
  readonly confirmValue: Value;
  readonly cancelValue: Value;
  readonly confirmLabel?: string;
  readonly cancelLabel?: string;
  readonly severity?: ConfirmDialogSeverity;
  readonly defaultAction?: ConfirmDialogAction;
  readonly height?: BoardHeight;
}

class ConfirmChoice<Value> implements Component {
  readonly inputLayer: TuiInputLayer = {
    pointerPolicy: "full",
    handleInput: (event) => this.handleTypedInput(event),
  };
  readonly cancelClaim: CancelClaim = {
    rung: "request",
    isActive: () => !this.settled && !this.disposed,
    settle: () => this.abort(),
  };

  private readonly dialog: ConfirmDialog<Value>;
  private readonly done: (value: Value | undefined) => void;
  private readonly requestRender: () => void;
  private readonly cancelValue: Value;
  private settled = false;
  private disposed = false;

  constructor(
    options: RunConfirmOptions<Value> & {
      readonly theme: Theme;
      readonly done: (value: Value | undefined) => void;
      readonly requestRender: () => void;
    },
  ) {
    this.done = options.done;
    this.requestRender = options.requestRender;
    this.cancelValue = options.cancelValue;
    this.dialog = new ConfirmDialog({
      title: options.title,
      message: options.message,
      severity: options.severity ?? "reversible",
      theme: options.theme,
      ...(options.confirmLabel === undefined ? {} : { confirmLabel: options.confirmLabel }),
      ...(options.cancelLabel === undefined ? {} : { cancelLabel: options.cancelLabel }),
      ...(options.defaultAction === undefined ? {} : { defaultAction: options.defaultAction }),
      confirmValue: options.confirmValue,
      onResult: (result): void => this.handleResult(result),
    });
  }

  get pointerPolicy(): PointerPolicy {
    return this.inputLayer.pointerPolicy;
  }

  render(width: number, context?: RenderContext): string[] {
    return this.dialog.render(width, this.abortAwareContext(context));
  }

  renderViewport(width: number, rows: number, context?: RenderContext): string[] {
    return this.dialog.renderViewport(width, rows, this.abortAwareContext(context));
  }

  handleInput(data: string): void {
    if (this.settled || this.disposed) return;
    const keybindings = getKeybindings();
    if (data === "q" || keybindings.matches(data, "tui.select.cancel")) {
      this.abort();
      return;
    }
    this.dialog.handleInput(data);
    this.requestRender();
  }

  invalidate(): void {
    this.dialog.invalidate();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.dialog.dispose();
  }

  private handleTypedInput(event: TuiInputEvent): void {
    if (event.type === "key") this.handleInput(event.data);
  }

  private handleResult(result: ConfirmDialogResult<Value>): void {
    if (result.action === "confirm") this.settle(result.value);
    else this.settle(this.cancelValue);
  }

  private abort(): void {
    this.settle(undefined);
  }

  private settle(value: Value | undefined): void {
    if (this.settled || this.disposed) return;
    this.settled = true;
    this.done(value);
  }

  private abortAwareContext(context: RenderContext | undefined): RenderContext | undefined {
    if (context === undefined) return undefined;
    return {
      publish: (region): void => {
        context.publish({
          ...region,
          handlePointer: (intent): void =>
            this.handlePointer(intent, (forwarded) => region.handlePointer(forwarded)),
        });
      },
      offset: (rows, columns = 0): RenderContext => {
        const child = context.offset(rows, columns);
        return this.abortAwareContext(child) ?? child;
      },
      ...(context.setBounds === undefined
        ? {}
        : {
            setBounds: (bounds, anchor): void => context.setBounds?.(bounds, anchor),
          }),
    };
  }

  private handlePointer(intent: PointerIntent, forward: (intent: PointerIntent) => void): void {
    if (intent.kind === "dismiss" && !intent.copyMode) {
      this.abort();
      return;
    }
    forward(intent);
    this.requestRender();
  }
}

/** Run a typed yes/no choice while keeping dismissal distinct from the cancel value. */
export function runConfirm<Value>(
  ctx: Pick<ExtensionContext, "ui">,
  options: RunConfirmOptions<Value>,
): Promise<Value | undefined> {
  const centered = options.height === "centered";
  return ctx.ui.custom<Value | undefined>(
    (tui, theme, _keybindings, done) =>
      new ConfirmChoice({
        ...options,
        theme,
        done,
        requestRender: (): void => tui.requestRender(),
      }),
    centered
      ? {
          overlay: true,
          overlayOptions: (): ReturnType<typeof modalOverlayOptions> =>
            modalOverlayOptions("small", {
              columns: process.stdout.columns,
              rows: process.stdout.rows,
            }),
        }
      : { overlay: false },
  );
}

async function runStep(
  ctx: Pick<ExtensionContext, "ui">,
  step: FormStep,
  theme: SelectListTheme | undefined,
  height: BoardHeight,
): Promise<string | undefined> {
  if (step.kind === "input") return runInput(ctx, step, height);
  if (step.kind === "pick") return pickValue(ctx, step.items, theme, height);
  const yes = step.yes ?? "yes";
  const no = step.no ?? "no";
  return runConfirm(ctx, {
    title: step.title,
    message: step.message ?? step.title,
    confirmValue: yes,
    cancelValue: no,
    confirmLabel: yes,
    cancelLabel: no,
    height,
  });
}

/** Run a linear form, aborting without committing values when any step closes. */
export async function runForm(
  ctx: Pick<ExtensionContext, "ui">,
  steps: readonly FormStep[],
  theme?: SelectListTheme,
  height: BoardHeight = "anchored",
): Promise<FormResult> {
  const values: Record<string, string> = {};
  for (const step of steps) {
    const value = await runStep(ctx, step, theme, height);
    if (value === undefined) return { aborted: true };
    values[step.key] = value;
  }
  return { aborted: false, values };
}
