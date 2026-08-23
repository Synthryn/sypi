import type { CatalogueComponent } from "./component-types.ts";
import { View as NativeView, type UIChild, type UICommonProps, type UIElement } from "@sytui/jsx";

import { createActionBinding } from "./actions.ts";
import {
  cells,
  disableBindings,
  fraction,
  mergeInteraction,
  mergeLayout,
  withDisabled,
  withRole,
} from "./component-helpers.ts";
import { cleanProps } from "./component-utils.ts";
import { Text } from "./controls.ts";
import { mergeUIClassName, UI_THEME_CLASS_NAMES } from "./theme.ts";

/** Maximum terminal dimension accepted by a split pane's cell calculations. */
export const MAX_SPLIT_PANE_DIMENSION = 32_768;
/** The default width used when a caller does not provide a source dimension. */
export const DEFAULT_SPLIT_PANE_COLUMNS = 80;
/** The width below which a split pane stacks its panes by default. */
export const DEFAULT_SPLIT_PANE_BREAKPOINT = 40;

const MAX_SPLIT_PANE_LABEL = 4_096;
const DEFAULT_SPLIT_RATIO = 0.5;

export type SplitPaneOrientation = "horizontal" | "vertical";

/**
 * A two-pane surface with a semantic, keyboard-focusable divider.
 *
 * `split` and `splitRatio` accept a ratio from zero to one, a percentage from
 * zero to one hundred, or basis points above one hundred.  This keeps the
 * controlled API convenient without allowing an unbounded cell calculation.
 */
export interface SplitPaneProps extends UICommonProps {
  readonly label?: string;
  /** Preferred explicit pane pair. Each pane may contain a child array. */
  readonly panes?: readonly [UIChild, UIChild];
  /** Optional aliases useful when composing a pane without an array literal. */
  readonly primary?: UIChild;
  readonly secondary?: UIChild;
  readonly first?: UIChild;
  readonly second?: UIChild;
  /** Width/height used by the bounded split calculation. */
  readonly columns?: number;
  readonly rows?: number;
  readonly orientation?: SplitPaneOrientation;
  /** Controlled split ratio; see the accepted forms documented above. */
  readonly split?: number;
  readonly splitRatio?: number;
  readonly initialSplit?: number;
  readonly minPaneSize?: number;
  readonly gap?: number;
  readonly compact?: boolean;
  readonly compactBreakpoint?: number;
  readonly disabled?: boolean;
  readonly primaryLabel?: string;
  readonly secondaryLabel?: string;
  readonly dividerLabel?: string;
  readonly resizeStep?: number;
  readonly resizeCommandId?: string;
  readonly resizeDecreaseCommandId?: string;
  readonly resizeIncreaseCommandId?: string;
  readonly resizeResetCommandId?: string;
  readonly focusPreviousCommandId?: string;
  readonly focusNextCommandId?: string;
  readonly dividerBindings?: UICommonProps["bindings"];
}

/** A bounded two-pane layout that leaves resize state in the caller. */
export const SplitPane: CatalogueComponent<SplitPaneProps> = (props: SplitPaneProps): UIElement => {
  const {
    children,
    className: sourceClassName,
    panes,
    primary,
    secondary,
    first,
    second,
    label: sourceLabel = "split pane",
    columns,
    rows,
    orientation = "horizontal",
    split,
    splitRatio,
    initialSplit,
    minPaneSize = 1,
    gap = 0,
    compact,
    compactBreakpoint = DEFAULT_SPLIT_PANE_BREAKPOINT,
    disabled = false,
    primaryLabel: sourcePrimaryLabel = "primary pane",
    secondaryLabel: sourceSecondaryLabel = "secondary pane",
    dividerLabel: sourceDividerLabel = "resize divider",
    resizeStep = 1,
    resizeCommandId = "split-pane.resize",
    resizeDecreaseCommandId = "split-pane.resize-decrease",
    resizeIncreaseCommandId = "split-pane.resize-increase",
    resizeResetCommandId = "split-pane.resize-reset",
    focusPreviousCommandId = "split-pane.focus-previous",
    focusNextCommandId = "split-pane.focus-next",
    dividerBindings,
    bindings,
    ...rest
  } = props;
  const label = boundedLabel(sourceLabel, "split pane");
  const primaryLabel = boundedLabel(sourcePrimaryLabel, "primary pane");
  const secondaryLabel = boundedLabel(sourceSecondaryLabel, "secondary pane");
  const dividerLabel = boundedLabel(sourceDividerLabel, "resize divider");
  const dimension = sourceDimension(orientation, columns, rows);
  const isCompact = compactLayout(compact, dimension, compactBreakpoint);
  const unavailable = disabledSurface(disabled, rest.style?.interaction?.disabled);
  const ratio = normalizedRatio(firstDefined(splitRatio, split, initialSplit));
  const minimum = boundedCell(minPaneSize, 1);
  const spacing = boundedCell(gap, 0);
  const resizeAmount = boundedCell(resizeStep, 1);
  const widths = paneDimensions(dimension, ratio, minimum, spacing, isCompact);
  const panePair = resolvePanes({ panes, primary, secondary, first, second, children });
  const primaryPane = pane(
    panePair[0],
    primaryLabel,
    `${String(rest.id ?? "split-pane")}:primary`,
    orientation,
    isCompact,
    widths.primary,
    unavailable,
  );
  const secondaryPane = pane(
    panePair[1],
    secondaryLabel,
    `${String(rest.id ?? "split-pane")}:secondary`,
    orientation,
    isCompact,
    widths.secondary,
    unavailable,
  );
  const divider = dividerSurface({
    label: dividerLabel,
    id: `${String(rest.id ?? "split-pane")}:divider`,
    orientation,
    compact: isCompact,
    disabled: unavailable,
    width: widths.divider,
    bindings: dividerBindings,
    resizeCommandId,
    resizeDecreaseCommandId,
    resizeIncreaseCommandId,
    resizeResetCommandId,
    focusPreviousCommandId,
    focusNextCommandId,
    resizeAmount,
  });

  return NativeView(
    cleanProps({
      ...rest,
      className: mergeUIClassName(
        rest.style?.recipe === undefined ? UI_THEME_CLASS_NAMES["ui-surface"] : undefined,
        sourceClassName,
      ),
      label,
      children: [primaryPane, divider, secondaryPane],
      style: rootStyle(rest.style, orientation, isCompact, spacing, unavailable),
      semantics: withRole(
        rootSemantics(rest.semantics, rest.id, label, isCompact, widths, unavailable),
        "region",
        label,
      ),
      bindings: unavailable ? disableBindings(bindings) : bindings,
    }),
  );
};

export type { UIChild };

interface PaneDimensions {
  readonly primary: number;
  readonly secondary: number;
  readonly divider: number;
}

function sourceDimension(
  orientation: SplitPaneOrientation,
  columns: number | undefined,
  rows: number | undefined,
): number {
  return boundedDimension(orientation === "horizontal" ? columns : rows);
}

function compactLayout(
  requested: boolean | undefined,
  dimension: number,
  breakpoint: number,
): boolean {
  return requested ?? dimension < boundedDimension(breakpoint);
}

function disabledSurface(requested: boolean, styled: boolean | undefined): boolean {
  return requested || styled === true;
}

function firstDefined(...values: readonly (number | undefined)[]): number | undefined {
  return values.find((value): value is number => value !== undefined);
}

function rootStyle(
  source: UICommonProps["style"],
  orientation: SplitPaneOrientation,
  compact: boolean,
  gap: number,
  disabled: boolean,
): UICommonProps["style"] {
  return mergeInteraction(
    mergeLayout(source, {
      direction: compact || orientation === "vertical" ? "column" : "row",
      gap,
      overflow: source?.layout?.overflow ?? "clip",
    }),
    { disabled, focusable: false },
  );
}

function rootSemantics(
  source: UICommonProps["semantics"],
  id: UICommonProps["id"],
  label: string,
  compact: boolean,
  widths: PaneDimensions,
  disabled: boolean,
): UICommonProps["semantics"] {
  const baseId = String(id ?? "split-pane");
  return {
    ...source,
    value: source?.value ?? (compact ? "stacked" : `${widths.primary}:${widths.secondary}`),
    description: source?.description ?? layoutDescription(compact),
    state: { ...source?.state, disabled },
    relationships: source?.relationships ?? [`${baseId}:primary`, `${baseId}:secondary`],
    name: source?.name ?? label,
    role: "region",
  };
}

function layoutDescription(compact: boolean): string {
  return compact
    ? "panes stacked for compact terminal width"
    : "panes separated by a resizable divider";
}

function paneDimensions(
  dimension: number,
  ratio: number,
  minimum: number,
  spacing: number,
  compact: boolean,
): PaneDimensions {
  if (compact) return { primary: 0, secondary: 0, divider: 1 };
  const available = Math.max(2, dimension - 1 - spacing * 2);
  const boundedMinimum = Math.min(minimum, Math.floor(available / 2));
  const primary = Math.min(
    available - boundedMinimum,
    Math.max(boundedMinimum, Math.round(available * ratio)),
  );
  return { primary, secondary: available - primary, divider: 1 };
}

function resolvePanes(options: {
  readonly panes: SplitPaneProps["panes"];
  readonly primary: UIChild | undefined;
  readonly secondary: UIChild | undefined;
  readonly first: UIChild | undefined;
  readonly second: UIChild | undefined;
  readonly children: UIChild | undefined;
}): readonly [UIChild | undefined, UIChild | undefined] {
  if (options.panes !== undefined) return options.panes;
  const primary = options.primary ?? options.first;
  const secondary = options.secondary ?? options.second;
  if (primary !== undefined || secondary !== undefined) return [primary, secondary];
  if (Array.isArray(options.children)) {
    return [options.children[0], options.children[1]];
  }
  return [options.children, undefined];
}

function pane(
  content: UIChild | undefined,
  label: string,
  id: string,
  orientation: SplitPaneOrientation,
  compact: boolean,
  width: number,
  disabled: boolean,
): UIElement {
  const fallback = content === undefined || content === null || content === false || content === "";
  return NativeView(
    cleanProps({
      id,
      label,
      children: fallback ? [Text({ text: `${label} empty`, tone: "muted" })] : content,
      style: mergeInteraction(
        mergeLayout(undefined, {
          direction: "column",
          overflow: "clip",
          ...(compact
            ? { width: fraction(1), height: fraction(1) }
            : orientation === "horizontal"
              ? { width: cells(width), height: fraction(1) }
              : { width: fraction(1), height: cells(width) }),
        }),
        { disabled, focusable: false },
      ),
      semantics: withRole(withDisabled(undefined, disabled), "region", label),
    }),
  );
}

function dividerSurface(options: {
  readonly label: string;
  readonly id: string;
  readonly orientation: SplitPaneOrientation;
  readonly compact: boolean;
  readonly disabled: boolean;
  readonly width: number;
  readonly bindings: SplitPaneProps["dividerBindings"];
  readonly resizeCommandId: string;
  readonly resizeDecreaseCommandId: string;
  readonly resizeIncreaseCommandId: string;
  readonly resizeResetCommandId: string;
  readonly focusPreviousCommandId: string;
  readonly focusNextCommandId: string;
  readonly resizeAmount: number;
}): UIElement {
  const unavailable = options.disabled || options.compact;
  const generated = dividerActions(options, unavailable);
  const actionBindings =
    options.bindings === undefined
      ? generated
      : unavailable
        ? disableBindings(options.bindings)
        : options.bindings;
  const glyph = options.compact
    ? Text({ text: "-", tone: "muted" })
    : options.orientation === "horizontal"
      ? Text({ text: "│", tone: "muted" })
      : Text({ text: "─", tone: "muted" });
  return NativeView(
    cleanProps({
      id: options.id,
      label: options.label,
      children: glyph,
      style: mergeInteraction(
        mergeLayout(undefined, {
          direction: "column",
          overflow: "clip",
          ...(options.compact
            ? { width: fraction(1), height: cells(options.width) }
            : options.orientation === "horizontal"
              ? { width: cells(options.width), height: fraction(1) }
              : { width: fraction(1), height: cells(options.width) }),
        }),
        { disabled: unavailable, focusable: !unavailable },
      ),
      semantics: withRole(
        {
          name: options.label,
          description: options.compact
            ? "resize unavailable while panes are stacked"
            : "use arrow keys or pointer drag to resize panes",
          value: options.compact ? "stacked" : "resizable",
          state: { disabled: unavailable },
        },
        "separator",
        options.label,
      ),
      bindings: actionBindings,
    }),
  );
}

function dividerActions(
  options: {
    readonly label: string;
    readonly orientation: SplitPaneOrientation;
    readonly compact: boolean;
    readonly resizeCommandId: string;
    readonly resizeDecreaseCommandId: string;
    readonly resizeIncreaseCommandId: string;
    readonly resizeResetCommandId: string;
    readonly focusPreviousCommandId: string;
    readonly focusNextCommandId: string;
    readonly resizeAmount: number;
  },
  disabled: boolean,
): readonly ReturnType<typeof createActionBinding>[] {
  const previousKey = options.orientation === "horizontal" ? "ArrowLeft" : "ArrowUp";
  const nextKey = options.orientation === "horizontal" ? "ArrowRight" : "ArrowDown";
  const step = String(options.resizeAmount);
  return Object.freeze([
    createActionBinding({
      commandId: options.resizeDecreaseCommandId,
      title: `decrease ${options.label} by ${step}`,
      disabled,
      keyboardRoutes: Object.freeze([{ keys: Object.freeze([previousKey]) }]),
      pointerRoutes: Object.freeze([]),
    }),
    createActionBinding({
      commandId: options.resizeIncreaseCommandId,
      title: `increase ${options.label} by ${step}`,
      disabled,
      keyboardRoutes: Object.freeze([{ keys: Object.freeze([nextKey]) }]),
      pointerRoutes: Object.freeze([]),
    }),
    createActionBinding({
      commandId: options.resizeResetCommandId,
      title: `reset ${options.label}`,
      disabled,
      keyboardRoutes: Object.freeze([{ keys: Object.freeze(["Home"]) }]),
      pointerRoutes: Object.freeze([]),
    }),
    createActionBinding({
      commandId: options.resizeCommandId,
      title: `drag ${options.label}`,
      disabled,
      keyboardRoutes: Object.freeze([{ keys: Object.freeze(["Enter"]) }]),
      pointerRoutes: Object.freeze([{ gesture: "drag", button: "primary" }]),
    }),
    createActionBinding({
      commandId: options.focusPreviousCommandId,
      title: `focus previous pane`,
      disabled,
      keyboardRoutes: Object.freeze([{ keys: Object.freeze(["Shift+Tab"]) }]),
      pointerRoutes: Object.freeze([{ gesture: "activate", button: "secondary" }]),
    }),
    createActionBinding({
      commandId: options.focusNextCommandId,
      title: `focus next pane`,
      disabled,
      keyboardRoutes: Object.freeze([{ keys: Object.freeze(["Tab"]) }]),
      pointerRoutes: Object.freeze([]),
    }),
  ]);
}

function boundedDimension(value: number | undefined): number {
  const source = value === undefined ? DEFAULT_SPLIT_PANE_COLUMNS : value;
  if (!Number.isSafeInteger(source)) return DEFAULT_SPLIT_PANE_COLUMNS;
  return Math.min(MAX_SPLIT_PANE_DIMENSION, Math.max(1, source));
}

function boundedCell(value: number, fallback: number): number {
  if (!Number.isSafeInteger(value)) return fallback;
  return Math.min(MAX_SPLIT_PANE_DIMENSION, Math.max(0, value));
}

function normalizedRatio(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return DEFAULT_SPLIT_RATIO;
  const ratio = value <= 1 ? value : value <= 100 ? value / 100 : value / 10_000;
  return Math.min(1, Math.max(0, ratio));
}

function boundedLabel(value: string, fallback: string): string {
  const normalized = value.replace(/[\r\n]+/gu, " ").trim();
  if (normalized.length === 0) return fallback;
  return Array.from(normalized).slice(0, MAX_SPLIT_PANE_LABEL).join("");
}
