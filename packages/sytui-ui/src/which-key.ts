import { truncateGraphemes, wrapToCells, type CommandKeymapInspection } from "@sytui/core";
import { View as NativeView, type UICommonProps, type UIElement } from "@sytui/jsx";

import { createActionBinding } from "./actions.ts";
import { mergeInteraction, mergeLayout, withRole, withSelection } from "./component-helpers.ts";
import {
  actionBindings,
  cleanProps,
  collectionItemKeys,
  scopedView,
  selectionNavigationBindings,
} from "./component-utils.ts";
import { Text } from "./controls.ts";
import { selectionMarker } from "./selection.ts";
import type { CatalogueComponent } from "./component-types.ts";
import { mergeUIClassName, UI_THEME_CLASS_NAMES } from "./theme.ts";
import { withResponsiveColumns } from "./responsive.ts";

export const DEFAULT_WHICH_KEY_COLUMNS = 80;
export const MAX_WHICH_KEY_COLUMNS = 32_768;
export const MAX_WHICH_KEY_ITEMS = 512;
export const MAX_WHICH_KEY_LABEL_LENGTH = 4_096;
export const MAX_WHICH_KEY_PREFIX_LENGTH = 256;
export const MAX_WHICH_KEY_DESCRIPTION_LENGTH = 4_096;

/** The inspectable keymap shape accepted by {@link WhichKey}. */
export type WhichKeyInspection = Pick<CommandKeymapInspection, "legend" | "layers" | "truncated">;

export interface WhichKeyProps extends UICommonProps {
  /** Snapshot from the same command registry that dispatches the actions. */
  readonly inspection: WhichKeyInspection;
  /** Optional leader sequence. Only routes below this prefix are shown. */
  readonly prefix?: string;
  readonly label?: string;
  readonly columns?: number;
  readonly maxItems?: number;
  /** Command ID used when a shortcut row is activated by keyboard or pointer. */
  readonly selectCommandId?: string;
  /** Command ID used by the optional close binding. */
  readonly closeCommandId?: string;
  /** Focused command identity. Defaults to the first enabled route. */
  readonly activeCommandId?: string;
  readonly showLayers?: boolean;
  readonly reducedMotion?: boolean;
}

/**
 * An actionable shortcut inspector. Unlike a static legend, each route keeps
 * its command identity, so keyboard and mouse activation can execute the
 * same command the keymap advertises.
 */
export const WhichKey: CatalogueComponent<WhichKeyProps> = (props: WhichKeyProps): UIElement => {
  if (props.columns === undefined) {
    return withResponsiveColumns(props, (resolvedProps) => WhichKey(resolvedProps));
  }
  const {
    children,
    inspection,
    prefix: sourcePrefix,
    label: sourceLabel = "which-key shortcuts",
    columns,
    maxItems,
    selectCommandId = "which-key.select",
    closeCommandId = "which-key.close",
    activeCommandId,
    showLayers = true,
    reducedMotion = false,
    className: sourceClassName,
    ...rest
  } = props;
  const prefix = boundedText(sourcePrefix, MAX_WHICH_KEY_PREFIX_LENGTH, "");
  const label = boundedText(sourceLabel, MAX_WHICH_KEY_LABEL_LENGTH, "which-key shortcuts");
  const safeColumns = boundedColumns(columns);
  const routes = collectRoutes(inspection, prefix);
  const itemLimit = boundedCount(maxItems, MAX_WHICH_KEY_ITEMS);
  const visible = routes.slice(0, itemLimit);
  const visibleKeys = collectionItemKeys(visible.map((route) => route.commandId));
  const truncated = inspection.truncated || routes.length > visible.length;
  const activeIndex = activeRouteIndex(visible, activeCommandId);
  const rows = visible.map((route, index) =>
    shortcutRow(
      route,
      index,
      index === activeIndex,
      safeColumns,
      selectCommandId,
      label,
      showLayers,
      reducedMotion,
      rest.id,
      visibleKeys[index],
    ),
  );
  if (rows.length === 0)
    rows.push(Text({ text: prefix ? "no shortcuts for prefix" : "no shortcuts", tone: "muted" }));
  if (truncated) rows.push(Text({ text: "some shortcuts omitted", tone: "muted" }));

  return NativeView(
    cleanProps({
      ...rest,
      children: [
        ...(prefix.length === 0 ? [] : [Text({ text: `prefix ${prefix}`, tone: "accent" })]),
        ...rows,
        ...(children === undefined ? [] : [children]),
      ],
      className: mergeUIClassName(
        rest.style?.recipe === undefined ? UI_THEME_CLASS_NAMES["ui-menu"] : undefined,
        sourceClassName,
      ),
      label,
      style: mergeInteraction(mergeLayout(rest.style, { direction: "column", overflow: "clip" }), {
        disabled: false,
        focusable: false,
      }),
      semantics: withRole(
        {
          ...rest.semantics,
          value: `${String(visible.length)} shortcuts${prefix.length === 0 ? "" : ` for ${prefix}`}`,
          description: reducedMotion
            ? "keyboard and pointer shortcuts; static presentation"
            : "keyboard and pointer shortcuts",
        },
        "listbox",
        label,
      ),
      bindings: [
        ...(rest.bindings ?? []),
        ...actionBindings(closeCommandId, `close ${label}`, false, ["Escape"]),
      ],
    }),
  );
};

interface WhichKeyRoute {
  readonly commandId: string;
  readonly label: string;
  readonly key: string;
  readonly layer: string;
  readonly disabled: boolean;
  readonly active: boolean;
  readonly description?: string;
}

function collectRoutes(inspection: WhichKeyInspection, prefix: string): readonly WhichKeyRoute[] {
  const normalizedPrefix = prefix.toLowerCase();
  const routes: WhichKeyRoute[] = [];
  for (const entry of inspection.legend.slice(0, MAX_WHICH_KEY_ITEMS)) {
    const label = boundedText(entry.label, MAX_WHICH_KEY_LABEL_LENGTH, "shortcut");
    for (const route of entry.routes.slice(0, 8)) {
      const display = boundedText(route.display, MAX_WHICH_KEY_PREFIX_LENGTH, "unbound");
      const lower = display.toLowerCase();
      if (
        normalizedPrefix.length > 0 &&
        lower !== normalizedPrefix &&
        !lower.startsWith(`${normalizedPrefix} `)
      ) {
        continue;
      }
      routes.push({
        commandId: boundedText(entry.commandId, MAX_WHICH_KEY_LABEL_LENGTH, "command"),
        label,
        key:
          prefix.length > 0 && lower.startsWith(normalizedPrefix)
            ? removePrefix(display, normalizedPrefix, prefix)
            : display,
        layer: boundedText(entry.layer, MAX_WHICH_KEY_LABEL_LENGTH, "default"),
        disabled: entry.disabled,
        active: entry.active === true,
        ...(entry.label.length > 0
          ? { description: boundedText(entry.label, MAX_WHICH_KEY_DESCRIPTION_LENGTH, "shortcut") }
          : {}),
      });
      if (routes.length >= MAX_WHICH_KEY_ITEMS) return routes;
    }
  }
  return routes;
}

/** Remove a matched prefix without depending on the process locale or UTF-16 width. */
function removePrefix(display: string, normalizedPrefix: string, sourcePrefix: string): string {
  let offset = 0;
  for (const codePoint of display) {
    offset += codePoint.length;
    if (display.slice(0, offset).toLowerCase() === normalizedPrefix) {
      return display.slice(offset).trim() || display;
    }
    if (display.slice(0, offset).toLowerCase().length > normalizedPrefix.length) break;
  }
  const fallback = display.slice(sourcePrefix.length).trim();
  return fallback || display;
}

function shortcutRow(
  route: WhichKeyRoute,
  index: number,
  active: boolean,
  columns: number,
  selectCommandId: string,
  parentLabel: string,
  showLayers: boolean,
  reducedMotion: boolean,
  ownerId: UICommonProps["id"],
  itemKey: UICommonProps["id"],
): UIElement {
  const disabled = route.disabled;
  const action = createActionBinding({
    actionId: route.commandId,
    commandId: selectCommandId,
    title: `run ${route.label}`,
    disabled,
    keyboardRoutes: [{ keys: ["Enter"] }],
    pointerRoutes: [{ gesture: "activate", button: "primary" }],
  });
  const visual = wrapToCells(`${route.key}  ${route.label}`, columns);
  return scopedView(
    cleanProps({
      children: [...(active ? [selectionMarker()] : [Text({ text: " " })]), Text({ text: visual })],
      className: mergeUIClassName(
        active ? "selected:bg-selection focus:bg-focus" : "hover:bg-focus",
        disabled ? "dim fg-muted" : undefined,
      ),
      style: mergeInteraction(mergeLayout(undefined, { direction: "row", overflow: "clip" }), {
        disabled,
        focusable: active,
      }),
      semantics: withRole(
        withSelection(
          {
            name: route.label,
            value: route.key,
            description: reducedMotion
              ? `${showLayers ? route.layer : "shortcut"}; static shortcut`
              : showLayers
                ? route.layer
                : "shortcut",
          },
          active,
          disabled,
        ),
        "option",
        route.label,
      ),
      bindings: [
        action,
        ...(active && !disabled
          ? selectionNavigationBindings(parentLabel, false, route.commandId)
          : []),
      ],
    }),
    ownerId,
    "which-key-row",
    itemKey,
    index,
  );
}

function activeRouteIndex(routes: readonly WhichKeyRoute[], commandId: string | undefined): number {
  if (commandId !== undefined) {
    const requested = routes.findIndex((route) => route.commandId === commandId && !route.disabled);
    if (requested >= 0) return requested;
  }
  return routes.findIndex((route) => !route.disabled);
}

function boundedCount(value: number | undefined, maximum: number): number {
  if (value === undefined || !Number.isSafeInteger(value)) return maximum;
  return Math.max(1, Math.min(maximum, value));
}

function boundedColumns(value: number | undefined): number {
  if (value === undefined || !Number.isSafeInteger(value)) return DEFAULT_WHICH_KEY_COLUMNS;
  return Math.max(20, Math.min(MAX_WHICH_KEY_COLUMNS, value));
}

function boundedText(value: string | undefined, maximum: number, fallback: string): string {
  const source = value === undefined || value.trim().length === 0 ? fallback : value;
  return truncateGraphemes(source, maximum);
}
