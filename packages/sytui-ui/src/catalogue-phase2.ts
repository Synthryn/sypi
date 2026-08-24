import { View as NativeView, type UICommonProps, type UIElement, type UIKey } from "@sytui/jsx";
import { createActionBinding } from "./actions.ts";
import {
  fraction,
  mergeInteraction,
  mergeLayout,
  withDisabled,
  withExpanded,
  withRelationships,
  withRole,
} from "./component-helpers.ts";
import { actionBindings, cleanProps, scopedNodeId, scopedView } from "./component-utils.ts";
import type { CatalogueComponent } from "./component-types.ts";
import { Text } from "./controls.ts";
import { mergeUIClassName, UI_THEME_CLASS_NAMES } from "./theme.ts";
import { boundedColumns, responsiveMode } from "./catalogue/shell-policy.ts";
import { withResponsiveColumns } from "./responsive.ts";
import {
  badgeClassName,
  boundedCount,
  boundedDividerLength,
  boundedIndex,
  boundedText,
  boundedTrackWidth,
  boundedUnit,
  clamp,
  clampInt,
  displayPageLabel,
  dividerLayout,
  finiteNumber,
  formatNumber,
  meterSemantics,
  meterTrack,
  pageTokens,
} from "./catalogue-phase2-shared.ts";

const MAX_PHASE2_LABEL_LENGTH = 4_096;
const MAX_PHASE2_VALUE_LENGTH = 4_096;
const MAX_PHASE2_PAGES = 256;
const DEFAULT_METER_WIDTH = 24;
export const MAX_ACCORDION_ITEMS = 256;

/** A small, non-interactive status pill that survives no-colour terminals. */
export interface BadgeProps extends UICommonProps {
  readonly label?: string;
  readonly tone?: "default" | "accent" | "success" | "warning" | "danger";
}

export const Badge: CatalogueComponent<BadgeProps> = (props: BadgeProps): UIElement => {
  const {
    children,
    className: sourceClassName,
    label: sourceLabel = "badge",
    tone = "default",
    ...rest
  } = props;
  const label = boundedText(sourceLabel, MAX_PHASE2_LABEL_LENGTH, "badge");
  const content = children === undefined ? Text({ text: label }) : children;
  return NativeView(
    cleanProps({
      ...rest,
      children: content,
      className: mergeUIClassName(badgeClassName(tone), sourceClassName),
      label,
      style: mergeLayout(rest.style, {
        direction: "row",
        overflow: rest.style?.layout?.overflow ?? "clip",
      }),
      semantics: withRole(
        { ...rest.semantics, value: rest.semantics?.value ?? label },
        "status",
        label,
      ),
    }),
  );
};

/** A semantic visual rule that is bounded in both orientations. */
export interface DividerProps extends UICommonProps {
  readonly label?: string;
  readonly orientation?: "horizontal" | "vertical";
  /** Length in cells for a vertical rule; horizontal rules use columns. */
  readonly length?: number;
  readonly columns?: number;
}

export const Divider: CatalogueComponent<DividerProps> = (props: DividerProps): UIElement => {
  if (props.columns === undefined) {
    return withResponsiveColumns(props, (resolvedProps) => Divider(resolvedProps));
  }
  const {
    children,
    className: sourceClassName,
    label: sourceLabel = "separator",
    orientation = "horizontal",
    length,
    columns,
    ...rest
  } = props;
  const label = boundedText(sourceLabel, MAX_PHASE2_LABEL_LENGTH, "separator");
  const safeLength = boundedDividerLength(
    length ?? (orientation === "horizontal" ? boundedColumns(columns) : 3),
  );
  const lineChildren =
    orientation === "horizontal"
      ? [Text({ text: "─".repeat(safeLength) })]
      : Array.from({ length: safeLength }, () => Text({ text: "│" }));
  return NativeView(
    cleanProps({
      ...rest,
      children: children === undefined ? lineChildren : [...lineChildren, children],
      className: mergeUIClassName("fg-muted", sourceClassName),
      label,
      style: mergeLayout(rest.style, dividerLayout(orientation, safeLength)),
      semantics: withRole(
        { ...rest.semantics, value: rest.semantics?.value ?? orientation },
        "separator",
        label,
      ),
    }),
  );
};

/** A deterministic spinner frame; hosts can rerender with a new frame index. */
export interface SpinnerProps extends UICommonProps {
  readonly label?: string;
  readonly active?: boolean;
  readonly frame?: number;
  readonly frames?: string;
}

export const Spinner: CatalogueComponent<SpinnerProps> = (props: SpinnerProps): UIElement => {
  const {
    children,
    className: sourceClassName,
    label: sourceLabel = "loading",
    active = true,
    frame = 0,
    frames = "|/-\\",
    ...rest
  } = props;
  const label = boundedText(sourceLabel, MAX_PHASE2_LABEL_LENGTH, "loading");
  const safeFrames = boundedText(frames, 64, "|");
  const frameValues = Array.from(safeFrames);
  const marker = active ? (frameValues[boundedIndex(frame, frameValues.length)] ?? "|") : " ";
  const value = active ? `${marker} ${label}` : label;
  return NativeView(
    cleanProps({
      ...rest,
      children: children === undefined ? Text({ text: value }) : [Text({ text: value }), children],
      className: mergeUIClassName(
        active ? UI_THEME_CLASS_NAMES["ui-loading"] : UI_THEME_CLASS_NAMES["ui-status"],
        sourceClassName,
      ),
      label,
      style: mergeLayout(rest.style, {
        direction: "row",
        width: rest.style?.layout?.width ?? fraction(1),
        overflow: rest.style?.layout?.overflow ?? "clip",
      }),
      semantics: {
        ...rest.semantics,
        role: "status",
        name: rest.semantics?.name ?? label,
        value: rest.semantics?.value ?? (active ? "loading" : "idle"),
        live: rest.semantics?.live ?? (active ? "polite" : "off"),
      },
    }),
  );
};

export interface MeterProps extends UICommonProps {
  readonly value: number;
  readonly min?: number;
  readonly max?: number;
  readonly label?: string;
  readonly columns?: number;
  readonly width?: number;
  readonly unit?: string;
  readonly showValue?: boolean;
}

/** A bounded quantitative meter with a text fallback and progress semantics. */
export const Meter: CatalogueComponent<MeterProps> = (props: MeterProps): UIElement => {
  if (props.columns === undefined) {
    return withResponsiveColumns(props, (resolvedProps) => Meter(resolvedProps));
  }
  const {
    children,
    className: sourceClassName,
    value,
    min = 0,
    max = 100,
    label: sourceLabel = "meter",
    columns,
    width = DEFAULT_METER_WIDTH,
    unit = "",
    showValue = true,
    ...rest
  } = props;
  const label = boundedText(sourceLabel, MAX_PHASE2_LABEL_LENGTH, "meter");
  const safeMin = finiteNumber(min);
  const safeMax = Math.max(safeMin + Number.EPSILON, finiteNumber(max));
  const safeValue = clamp(finiteNumber(value), safeMin, safeMax);
  const ratio = (safeValue - safeMin) / (safeMax - safeMin);
  const safeColumns = boundedColumns(columns);
  const compact = responsiveMode(safeColumns) === "narrow";
  const trackWidth = boundedTrackWidth(width, safeColumns, compact, showValue);
  const valueLabel = `${formatNumber(safeValue)}${boundedUnit(unit)}`;
  const rangeLabel = `${formatNumber(safeMin)}–${formatNumber(safeMax)}`;
  const track = meterTrack(ratio, trackWidth, compact, showValue, valueLabel);
  return NativeView(
    cleanProps({
      ...rest,
      children: children === undefined ? Text({ text: track }) : [Text({ text: track }), children],
      className: mergeUIClassName(
        rest.style?.recipe === undefined ? UI_THEME_CLASS_NAMES["ui-status"] : undefined,
        sourceClassName,
      ),
      label,
      style: mergeLayout(rest.style, {
        direction: "column",
        width: rest.style?.layout?.width ?? fraction(1),
        overflow: rest.style?.layout?.overflow ?? "clip",
      }),
      semantics: meterSemantics(rest.semantics, label, valueLabel, rangeLabel, safeValue, safeMax),
    }),
  );
};

export interface PaginationProps extends UICommonProps {
  readonly page: number;
  readonly pageCount: number;
  readonly label?: string;
  readonly columns?: number;
  readonly disabled?: boolean;
  readonly showEdges?: boolean;
  readonly selectCommandId?: string;
  readonly previousCommandId?: string;
  readonly nextCommandId?: string;
  readonly firstCommandId?: string;
  readonly lastCommandId?: string;
}

/** A bounded page navigator with compact narrow-screen labels. */
export const Pagination: CatalogueComponent<PaginationProps> = (
  props: PaginationProps,
): UIElement => {
  if (props.columns === undefined) {
    return withResponsiveColumns(props, (resolvedProps) => Pagination(resolvedProps));
  }
  const {
    children,
    page,
    pageCount,
    label: sourceLabel = "pagination",
    columns,
    disabled = false,
    showEdges = true,
    selectCommandId = "pagination.select",
    previousCommandId = "pagination.previous",
    nextCommandId = "pagination.next",
    firstCommandId = "pagination.first",
    lastCommandId = "pagination.last",
    ...rest
  } = props;
  const label = boundedText(sourceLabel, MAX_PHASE2_LABEL_LENGTH, "pagination");
  const safePageCount = boundedCount(pageCount, MAX_PHASE2_PAGES);
  const safePage = clampInt(page, 1, safePageCount);
  const compact = responsiveMode(boundedColumns(columns)) === "narrow";
  const tokens = pageTokens(safePage, safePageCount, compact, showEdges);
  const controls = paginationControls({
    disabled,
    firstCommandId,
    lastCommandId,
    nextCommandId,
    ownerId: rest.id,
    previousCommandId,
    safePage,
    safePageCount,
    selectCommandId,
    showEdges,
    tokens,
  });
  return NativeView(
    cleanProps({
      ...rest,
      children: children === undefined ? controls : [...controls, children],
      label,
      style: mergeLayout(rest.style, {
        direction: "row",
        width: rest.style?.layout?.width ?? fraction(1),
        overflow: rest.style?.layout?.overflow ?? "scroll",
      }),
      semantics: withRole(
        {
          ...rest.semantics,
          value: rest.semantics?.value ?? `page ${String(safePage)} of ${String(safePageCount)}`,
        },
        "toolbar",
        label,
      ),
    }),
  );
};

interface PaginationControlsOptions {
  readonly disabled: boolean;
  readonly firstCommandId: string;
  readonly lastCommandId: string;
  readonly nextCommandId: string;
  readonly ownerId: UIKey | undefined;
  readonly previousCommandId: string;
  readonly safePage: number;
  readonly safePageCount: number;
  readonly selectCommandId: string;
  readonly showEdges: boolean;
  readonly tokens: readonly (number | "ellipsis")[];
}

function paginationControls(options: PaginationControlsOptions): readonly UIElement[] {
  const controls: UIElement[] = [];
  let index = 0;
  const push = (
    name: string,
    controlLabel: string,
    commandId: string,
    disabled: boolean,
    keys: readonly string[],
    actionId?: UIKey,
    selected = false,
  ): void => {
    controls.push(
      pageControl(
        name,
        controlLabel,
        commandId,
        disabled,
        keys,
        actionId,
        selected,
        options.ownerId,
        index++,
      ),
    );
  };
  if (options.showEdges) {
    push(
      "first",
      "first page",
      options.firstCommandId,
      options.disabled || options.safePage === 1,
      ["Home"],
    );
  }
  push(
    "previous",
    "previous page",
    options.previousCommandId,
    options.disabled || options.safePage === 1,
    ["ArrowLeft", "PageDown"],
  );
  for (const token of options.tokens) {
    if (token === "ellipsis") {
      controls.push(Text({ text: "...", tone: "muted" }));
      continue;
    }
    push(
      `page-${String(token)}`,
      `page ${String(token)}`,
      options.selectCommandId,
      options.disabled,
      ["Enter", " "],
      token,
      token === options.safePage,
    );
  }
  push(
    "next",
    "next page",
    options.nextCommandId,
    options.disabled || options.safePage === options.safePageCount,
    ["ArrowRight", "PageUp"],
  );
  if (options.showEdges) {
    push(
      "last",
      "last page",
      options.lastCommandId,
      options.disabled || options.safePage === options.safePageCount,
      ["End"],
    );
  }
  return controls;
}

interface PageControlOptions {
  readonly actionId?: UIKey;
  readonly selected?: boolean;
}

function pageControl(
  id: string,
  label: string,
  commandId: string,
  disabled: boolean,
  keys: readonly string[],
  actionId?: UIKey,
  selected = false,
  ownerId?: UIKey,
  index = 0,
): UIElement {
  const safeLabel = boundedText(label, MAX_PHASE2_LABEL_LENGTH, "page");
  const options: PageControlOptions = { ...(actionId === undefined ? {} : { actionId }), selected };
  return scopedView(
    cleanProps({
      children: Text({ text: displayPageLabel(safeLabel) }),
      className: selected ? "selected:bg-selection" : undefined,
      style: mergeInteraction(mergeLayout(undefined, { direction: "row", overflow: "clip" }), {
        disabled,
        focusable: !disabled,
      }),
      semantics: withRole(
        {
          state: { disabled, selected: options.selected === true },
        },
        "button",
        safeLabel,
      ),
      bindings: actionBindings(commandId, safeLabel, disabled, keys, options.actionId),
    }),
    ownerId,
    "pagination-control",
    id,
    index,
  );
}

export interface AccordionItem {
  readonly id: UIKey;
  readonly label: string;
  readonly content: UIElement;
  readonly expanded?: boolean;
  readonly disabled?: boolean;
  readonly commandId?: string;
}

export interface AccordionProps extends UICommonProps {
  readonly items: readonly AccordionItem[];
  readonly label?: string;
  readonly expandedIds?: readonly UIKey[];
  readonly maxItems?: number;
  readonly multiple?: boolean;
}

/** A disclosure collection with stable header/panel relationships. */
export const Accordion: CatalogueComponent<AccordionProps> = (props: AccordionProps): UIElement => {
  const {
    children,
    items,
    label: sourceLabel = "accordion",
    expandedIds,
    maxItems,
    multiple = true,
    ...rest
  } = props;
  const label = boundedText(sourceLabel, MAX_PHASE2_LABEL_LENGTH, "accordion");
  const rootDisabled = rest.style?.interaction?.disabled === true;
  const itemLimit =
    maxItems === undefined ? MAX_ACCORDION_ITEMS : boundedCount(maxItems, MAX_ACCORDION_ITEMS);
  const admittedItems = items.slice(0, itemLimit);
  const expandedKeys =
    expandedIds === undefined
      ? undefined
      : new Set<string>(
          expandedIds.slice(0, MAX_ACCORDION_ITEMS).map((candidate) => String(candidate)),
        );
  let firstExpanded = false;
  const rows: UIElement[] = admittedItems.map((item, index) => {
    const itemLabel = boundedText(item.label, MAX_PHASE2_LABEL_LENGTH, "section");
    const requested =
      expandedKeys === undefined ? item.expanded === true : expandedKeys.has(String(item.id));
    const expanded = requested && (multiple || !firstExpanded);
    if (expanded) firstExpanded = true;
    const disabled = rootDisabled || item.disabled === true;
    const headerId = scopedNodeId(rest.id, "accordion-header", item.id, index);
    const panelId =
      headerId === undefined
        ? undefined
        : scopedNodeId(headerId, "accordion-panel", item.id, index);
    const headerBindings = accordionBindings(
      item.commandId ?? "accordion.toggle",
      itemLabel,
      disabled,
    );
    const header = NativeView(
      cleanProps({
        ...(headerId === undefined ? {} : { id: headerId }),
        children: [Text({ text: expanded ? "[-]" : "[+]" }), Text({ text: itemLabel })],
        className: expanded ? "selected:bg-selection" : undefined,
        style: mergeInteraction(mergeLayout(undefined, { direction: "row", overflow: "clip" }), {
          disabled,
          focusable: !disabled,
        }),
        semantics: withRole(
          withRelationships(
            withExpanded(withDisabled({ name: itemLabel }, disabled), expanded),
            expanded && panelId !== undefined ? [panelId] : [],
          ),
          "button",
          itemLabel,
        ),
        bindings: headerBindings,
      }),
    );
    const panel = expanded
      ? NativeView(
          cleanProps({
            ...(panelId === undefined ? {} : { id: panelId }),
            children: item.content,
            style: mergeLayout(undefined, {
              direction: "column",
              width: fraction(1),
              overflow: "clip",
            }),
            semantics: withRole(
              withRelationships(
                { name: `${itemLabel} content` },
                headerId === undefined ? [] : [headerId],
              ),
              "region",
              `${itemLabel} content`,
            ),
          }),
        )
      : undefined;
    return NativeView(
      cleanProps({
        children: panel === undefined ? header : [header, panel],
        style: mergeLayout(undefined, { direction: "column", overflow: "clip" }),
      }),
    );
  });
  if (rows.length === 0) rows.push(Text({ text: "no sections", tone: "muted" }));
  if (items.length > admittedItems.length) {
    rows.push(Text({ text: "some sections omitted", tone: "muted" }));
  }
  return NativeView(
    cleanProps({
      ...rest,
      children: children === undefined ? rows : [...rows, children],
      label,
      style: mergeLayout(rest.style, {
        direction: "column",
        width: rest.style?.layout?.width ?? fraction(1),
        overflow: rest.style?.layout?.overflow ?? "clip",
      }),
      semantics: withRole(rest.semantics, "region", label),
    }),
  );
};

function accordionBindings(commandId: string, label: string, disabled: boolean) {
  return Object.freeze([
    ...actionBindings(commandId, `toggle ${label}`, disabled, ["Enter", " "]),
    createActionBinding({
      commandId: "selection.previous",
      title: `previous section`,
      disabled,
      keyboardRoutes: Object.freeze([
        Object.freeze({ keys: Object.freeze(["ArrowUp"]) }),
        Object.freeze({ keys: Object.freeze(["k"]) }),
      ]),
      pointerRoutes: Object.freeze([]),
    }),
    createActionBinding({
      commandId: "selection.next",
      title: `next section`,
      disabled,
      keyboardRoutes: Object.freeze([
        Object.freeze({ keys: Object.freeze(["ArrowDown"]) }),
        Object.freeze({ keys: Object.freeze(["j"]) }),
      ]),
      pointerRoutes: Object.freeze([]),
    }),
    createActionBinding({
      commandId: "selection.first",
      title: "first section",
      disabled,
      keyboardRoutes: Object.freeze([Object.freeze({ keys: Object.freeze(["Home"]) })]),
      pointerRoutes: Object.freeze([]),
    }),
    createActionBinding({
      commandId: "selection.last",
      title: "last section",
      disabled,
      keyboardRoutes: Object.freeze([Object.freeze({ keys: Object.freeze(["End"]) })]),
      pointerRoutes: Object.freeze([]),
    }),
  ]);
}

export interface TooltipProps extends UICommonProps {
  readonly content: string;
  readonly label?: string;
  readonly open?: boolean;
  readonly openCommandId?: string;
  readonly closeCommandId?: string;
}

/** A focus- and pointer-discoverable tooltip with an optional live surface. */
export const Tooltip: CatalogueComponent<TooltipProps> = (props: TooltipProps): UIElement => {
  const {
    children,
    className: sourceClassName,
    content: sourceContent,
    label: sourceLabel = "tooltip",
    open = false,
    openCommandId = "tooltip.open",
    closeCommandId = "tooltip.close",
    bindings,
    id,
    ...rest
  } = props;
  const label = boundedText(sourceLabel, MAX_PHASE2_LABEL_LENGTH, "tooltip");
  const content = boundedText(sourceContent, MAX_PHASE2_VALUE_LENGTH, "tooltip unavailable");
  const contentId = id === undefined ? undefined : `${String(id)}:content`;
  const trigger = NativeView(
    cleanProps({
      id,
      children: children === undefined ? Text({ text: label }) : children,
      className: mergeUIClassName(UI_THEME_CLASS_NAMES["ui-button"], sourceClassName),
      style: mergeInteraction(mergeLayout(undefined, { direction: "row", overflow: "clip" }), {
        disabled: false,
        focusable: true,
      }),
      semantics: withRole(
        withRelationships(
          withExpanded({ name: label }, open),
          contentId === undefined ? [] : [contentId],
        ),
        "button",
        label,
      ),
      bindings:
        bindings ??
        actionBindings(
          open ? closeCommandId : openCommandId,
          `${open ? "close" : "show"} ${label}`,
          false,
          ["Enter", " "],
        ),
    }),
  );
  const contentSurface = open
    ? NativeView(
        cleanProps({
          ...(contentId === undefined ? {} : { id: contentId }),
          children: Text({ text: content }),
          className: UI_THEME_CLASS_NAMES["ui-menu"],
          label: `${label} details`,
          style: mergeLayout(undefined, {
            direction: "column",
            width: fraction(1),
            overflow: "clip",
          }),
          semantics: withRole(
            withRelationships(
              { name: `${label} details`, value: content, live: "polite" },
              id === undefined ? [] : [id],
            ),
            "status",
            `${label} details`,
          ),
          bindings: [
            createActionBinding({
              commandId: closeCommandId,
              title: `close ${label}`,
              keyboardRoutes: Object.freeze([Object.freeze({ keys: Object.freeze(["Escape"]) })]),
              pointerRoutes: Object.freeze([
                Object.freeze({ gesture: "context", button: "secondary" }),
              ]),
            }),
          ],
        }),
      )
    : undefined;
  return NativeView(
    cleanProps({
      ...rest,
      children: contentSurface === undefined ? trigger : [trigger, contentSurface],
      label,
      style: mergeLayout(rest.style, {
        direction: "column",
        width: rest.style?.layout?.width ?? fraction(1),
        overflow: rest.style?.layout?.overflow ?? "clip",
      }),
      semantics: withRole(rest.semantics, "region", label),
    }),
  );
};
