import {
  type Component,
  type RenderContext,
  type SelectItem,
  type SelectListTheme,
  Input,
  SelectList,
  wrapTextWithAnsi,
} from "@synthryn/sypi-tui";

import { getSelectListTheme } from "../../modes/interactive/theme/theme.ts";
import type { ExtensionContext } from "../extensions/types.ts";
import { card } from "./card.ts";
import type { LineBuilder } from "./component.ts";
import { modalOverlayOptions } from "./overlay.ts";
import { bindTheme, span, type BoundTheme } from "./span.ts";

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

/** Forward fixed interaction fields; pointer policy stays live across board modes. */
function forwardComponent(inner: Component): Partial<Component> {
  return {
    ...(inner.handleInput === undefined
      ? {}
      : { handleInput: (data: string): void => inner.handleInput?.(data) }),
    ...(inner.cancelClaim === undefined ? {} : { cancelClaim: inner.cancelClaim }),
    ...(inner.inputLayer === undefined ? {} : { inputLayer: inner.inputLayer }),
  };
}

function forwardPointerPolicy(outer: Component, inner: Component): void {
  if (inner.pointerPolicy === undefined) return;
  Object.defineProperty(outer, "pointerPolicy", {
    configurable: true,
    enumerable: true,
    get: () => inner.pointerPolicy,
  });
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
    invalidate: (): void => inner.invalidate(),
    ...forwardComponent(inner),
  };
  forwardPointerPolicy(framed, inner);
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
    invalidate: (): void => inner.invalidate(),
    ...forwardComponent(inner),
  };
  forwardPointerPolicy(wrapped, inner);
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
            modalOverlayOptions("normal", {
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
  const list = new SelectList(
    [...items],
    Math.min(Math.max(items.length, 1), 12),
    theme ?? getSelectListTheme(),
  );
  list.onSelect = (item): void => done(item.value);
  list.onCancel = (): void => done(undefined);
  return list;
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
      const list = new SelectList(
        options.map((value) => ({ value, label: value })),
        Math.min(Math.max(options.length, 1), 12),
        {
          selectedPrefix: (text: string): string => host.fg("accent", text),
          selectedText: (text: string): string => host.fg("accent", text),
          description: (text: string): string => host.fg("muted", text),
          scrollInfo: (text: string): string => host.fg("muted", text),
          noMatch: (text: string): string => host.fg("muted", text),
        },
      );
      list.onSelect = (item): void => done(item.value);
      list.onCancel = (): void => done(undefined);
      return {
        render: (width: number, context?: RenderContext): string[] => {
          const message = title
            .split(/\r?\n/u)
            .flatMap((line) => (line === "" ? [""] : wrapTextWithAnsi(line, Math.max(1, width))));
          return [
            ...message.map((line) => host.fg("text", line)),
            "",
            ...list.render(width, context?.offset(0, message.length + 1)),
          ];
        },
        invalidate: (): void => list.invalidate(),
        handleInput: (data: string): void => list.handleInput(data),
        cancelClaim: list.cancelClaim,
        inputLayer: list.inputLayer,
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
    (done, host) => {
      const input = new Input();
      input.focused = true;
      let issue: string | undefined;
      input.onSubmit = (value: string): void => {
        issue = step.validate?.(value);
        if (issue === undefined) done(value);
        else host.requestRender();
      };
      input.onEscape = (): void => done(undefined);
      return {
        render: (width: number): string[] => {
          const hint = issue ?? (input.getValue() === "" ? step.placeholder : undefined);
          return hint === undefined
            ? input.render(width)
            : [...input.render(width), host.theme.fg("error", hint)];
        },
        invalidate: (): void => input.invalidate(),
        handleInput: (data: string): void => input.handleInput(data),
      };
    },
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
  return pickValue(
    ctx,
    [
      { value: yes, label: yes },
      { value: no, label: no },
    ],
    theme,
    height,
  );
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
