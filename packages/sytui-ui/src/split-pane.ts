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
  withRelationships,
  withRole,
} from "./component-helpers.ts";
import { cleanProps } from "./component-utils.ts";
import { Text } from "./controls.ts";
import { mergeUIClassName, UI_THEME_CLASS_NAMES } from "./theme.ts";
import { withResponsiveColumns } from "./responsive.ts";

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
  /**
   * Maximum width/height of either pane while the divider is resized. When
   * the available axis is wider than two maxima, both panes use the maximum,
   * stay leading-aligned, and the unused trailing space is intentional. This
   * avoids violating the cap when the requested minimum and available span
   * cannot fill the axis. If this is smaller than `minPaneSize`, the maximum
   * wins and the minimum is relaxed so both panes remain within the cap.
   */
  readonly maxPaneSize?: number;
  /** Collapse one pane while keeping its divider and restore action reachable. */
  readonly collapsed?: "primary" | "secondary";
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
  readonly collapsePrimaryCommandId?: string;
  readonly collapseSecondaryCommandId?: string;
  readonly restoreCommandId?: string;
  readonly focusPreviousCommandId?: string;
  readonly focusNextCommandId?: string;
  readonly dividerBindings?: UICommonProps["bindings"];
}

/** A bounded two-pane layout that leaves resize state in the caller. */
export const SplitPane: CatalogueComponent<SplitPaneProps> = (props: SplitPaneProps): UIElement => {
  if (props.columns === undefined) {
    return withResponsiveColumns(props, (resolvedProps) => SplitPane(resolvedProps));
  }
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
    maxPaneSize,
    collapsed,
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
    collapsePrimaryCommandId = "split-pane.collapse-primary",
    collapseSecondaryCommandId = "split-pane.collapse-secondary",
    restoreCommandId = "split-pane.restore",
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
  const maximum = maxPaneSize === undefined ? undefined : boundedCell(maxPaneSize, minimum);
  const spacing = boundedCell(gap, 0);
  const resizeAmount = boundedCell(resizeStep, 1);
  const widths = paneDimensions(dimension, ratio, minimum, maximum, spacing, isCompact, collapsed);
  const panePair = resolvePanes({ panes, primary, secondary, first, second, children });
  const primaryPane = pane(
    panePair[0],
    primaryLabel,
    `${String(rest.id ?? "split-pane")}:primary`,
    orientation,
    isCompact,
    widths.primary,
    unavailable,
    collapsed === "primary",
  );
  const secondaryPane = pane(
    panePair[1],
    secondaryLabel,
    `${String(rest.id ?? "split-pane")}:secondary`,
    orientation,
    isCompact,
    widths.secondary,
    unavailable,
    collapsed === "secondary",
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
    collapsePrimaryCommandId,
    collapseSecondaryCommandId,
    restoreCommandId,
    focusPreviousCommandId,
    focusNextCommandId,
    resizeAmount,
    collapsed,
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
        rootSemantics(rest.semantics, rest.id, label, isCompact, widths, unavailable, collapsed),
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
  collapsed: SplitPaneProps["collapsed"],
): UICommonProps["semantics"] {
  const baseId = String(id ?? "split-pane");
  const relationships = withRelationships(source, [
    `${baseId}:primary`,
    `${baseId}:divider`,
    `${baseId}:secondary`,
  ]).relationships;
  return {
    ...source,
    value:
      source?.value ??
      (compact
        ? "stacked"
        : collapsed === undefined
          ? `${widths.primary}:${widths.secondary}`
          : `${collapsed} collapsed`),
    description: source?.description ?? layoutDescription(compact, collapsed),
    state: { ...source?.state, disabled },
    relationships,
    name: source?.name ?? label,
    role: "region",
  };
}

function layoutDescription(compact: boolean, collapsed: SplitPaneProps["collapsed"]): string {
  if (compact) return "panes stacked for compact terminal width";
  if (collapsed === undefined) return "panes separated by a resizable divider";
  return `${collapsed} pane collapsed; use the divider to restore it`;
}

function paneDimensions(
  dimension: number,
  ratio: number,
  minimum: number,
  maximum: number | undefined,
  spacing: number,
  compact: boolean,
  collapsed: SplitPaneProps["collapsed"],
): PaneDimensions {
  if (compact) return { primary: 0, secondary: 0, divider: 1 };
  const available = Math.max(2, dimension - 1 - spacing * 2);
  const boundedMinimum = Math.min(minimum, Math.floor(available / 2));
  const paneMinimum = maximum === undefined ? boundedMinimum : Math.min(boundedMinimum, maximum);
  const paneMaximum =
    maximum === undefined ? available - paneMinimum : Math.min(available - paneMinimum, maximum);
  if (collapsed === "primary") {
    return {
      primary: 0,
      secondary: maximum === undefined ? available : Math.min(available, maximum),
      divider: 1,
    };
  }
  if (collapsed === "secondary") {
    return {
      primary: maximum === undefined ? available : Math.min(available, maximum),
      secondary: 0,
      divider: 1,
    };
  }

  // A capped pair may leave deliberate trailing slack. Solving the ratio
  // against the capped pair width keeps both panes within the requested cap
  // while preserving the split whenever the available axis permits it.
  const pairAvailable = maximum === undefined ? available : Math.min(available, maximum * 2);
  const primaryMinimum = Math.max(paneMinimum, pairAvailable - paneMaximum);
  const primaryMaximum = Math.min(paneMaximum, pairAvailable - paneMinimum);
  const primary = Math.min(
    primaryMaximum,
    Math.max(primaryMinimum, Math.round(pairAvailable * ratio)),
  );
  const secondary = pairAvailable - primary;
  return {
    primary: maximum === undefined ? primary : Math.min(primary, maximum),
    secondary: maximum === undefined ? secondary : Math.min(secondary, maximum),
    divider: 1,
  };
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
  collapsed: boolean,
): UIElement {
  const fallback = content === undefined || content === null || content === false || content === "";
  const unavailable = disabled || collapsed;
  return NativeView(
    cleanProps({
      id,
      label,
      children: collapsed
        ? undefined
        : fallback
          ? [Text({ text: `${label} empty`, tone: "muted" })]
          : content,
      style: mergeInteraction(
        mergeLayout(undefined, {
          direction: "column",
          overflow: "clip",
          ...(collapsed
            ? { width: cells(0), height: cells(0) }
            : compact
              ? { width: fraction(1), height: fraction(1) }
              : orientation === "horizontal"
                ? { width: cells(width), height: fraction(1) }
                : { width: fraction(1), height: cells(width) }),
        }),
        { disabled: unavailable, focusable: false },
      ),
      semantics: withRole(withDisabled(undefined, unavailable), "region", label),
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
  readonly collapsePrimaryCommandId: string;
  readonly collapseSecondaryCommandId: string;
  readonly restoreCommandId: string;
  readonly focusPreviousCommandId: string;
  readonly focusNextCommandId: string;
  readonly resizeAmount: number;
  readonly collapsed: SplitPaneProps["collapsed"];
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
            : options.collapsed === undefined
              ? "use arrow keys or pointer drag to resize panes"
              : `restore ${options.collapsed} pane or resize panes`,
          value: options.compact
            ? "stacked"
            : options.collapsed === undefined
              ? "resizable"
              : `${options.collapsed} collapsed`,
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
    readonly collapsePrimaryCommandId: string;
    readonly collapseSecondaryCommandId: string;
    readonly restoreCommandId: string;
    readonly focusPreviousCommandId: string;
    readonly focusNextCommandId: string;
    readonly resizeAmount: number;
    readonly collapsed: SplitPaneProps["collapsed"];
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
    createActionBinding({
      commandId: options.collapsePrimaryCommandId,
      title: "collapse primary pane",
      disabled: disabled || options.collapsed === "primary",
      keyboardRoutes: Object.freeze([{ keys: Object.freeze(["Control+ArrowLeft"]) }]),
      pointerRoutes: Object.freeze([]),
    }),
    createActionBinding({
      commandId: options.collapseSecondaryCommandId,
      title: "collapse secondary pane",
      disabled: disabled || options.collapsed === "secondary",
      keyboardRoutes: Object.freeze([{ keys: Object.freeze(["Control+ArrowRight"]) }]),
      pointerRoutes: Object.freeze([]),
    }),
    createActionBinding({
      commandId: options.restoreCommandId,
      title: "restore collapsed pane",
      disabled: disabled || options.collapsed === undefined,
      keyboardRoutes: Object.freeze([{ keys: Object.freeze(["Control+0"]) }]),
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
