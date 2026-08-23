import type { CatalogueComponent } from "./component-types.ts";
import type { CommandKeymapInspection } from "@sytui/core";
import {
  Text as NativeText,
  View as NativeView,
  type UICommonProps,
  type UIElement,
  type UISemantics,
  type UIStyle,
} from "@sytui/jsx";
import { mergeLayout } from "./component-helpers.ts";
import { cleanProps } from "./component-utils.ts";

export const DEFAULT_KEYBOARD_LEGEND_COLUMNS = 80;
export const MAX_KEYBOARD_LEGEND_COLUMNS = 32_768;
export const MAX_KEYBOARD_LEGEND_ITEMS = 512;
export const MAX_KEYBOARD_LEGEND_ROUTES = 16;
export const MAX_KEYBOARD_LEGEND_LABEL_LENGTH = 4_096;
export const MAX_KEYBOARD_LEGEND_KEY_LENGTH = 512;
export const MAX_KEYBOARD_LEGEND_DESCRIPTION_LENGTH = 4_096;

/** The inspectable keymap shape accepted by {@link KeyboardLegend}. */
export type KeyboardLegendInspection = Pick<CommandKeymapInspection, "legend" | "truncated"> &
  Partial<Pick<CommandKeymapInspection, "layers">>;

/** A small, public legend item that does not require exposing command identity. */
export interface KeyboardLegendItem {
  readonly label: string;
  /** Alternative routes for the same action. A route may contain multiple strokes. */
  readonly keys: readonly string[];
  readonly active?: boolean;
  readonly disabled?: boolean;
  readonly description?: string;
  /** Optional layer label used when `showLayers` is enabled. */
  readonly layer?: string;
}

export interface KeyboardLegendProps extends UICommonProps {
  /** Static legend entries. Ignored when `inspection` is supplied. */
  readonly items?: readonly KeyboardLegendItem[];
  /** A keymap snapshot from `inspectKeymap` or a command registry observer. */
  readonly inspection?: KeyboardLegendInspection;
  readonly label?: string;
  /** Terminal width used for deterministic text wrapping. */
  readonly columns?: number;
  /** Maximum entries materialized from either input source. */
  readonly maxItems?: number;
  /** Controlled expansion state, normally derived from the focused surface. */
  readonly expanded?: boolean;
  /** Convenience focus signal for callers that do not need separate state. */
  readonly focused?: boolean;
  readonly emptyLabel?: string;
  readonly truncatedLabel?: string;
  /** Render inspectable command layers as accessible headings. */
  readonly showLayers?: boolean;
}

/** Displays bounded keyboard help while preserving keymap state for assistive output. */
export const KeyboardLegend: CatalogueComponent<KeyboardLegendProps> = (
  props: KeyboardLegendProps,
): UIElement => {
  const {
    children,
    items,
    inspection,
    label: sourceLabel = "keyboard shortcuts",
    columns,
    maxItems,
    expanded,
    focused,
    emptyLabel = "no shortcuts",
    truncatedLabel = "some shortcuts omitted",
    showLayers = false,
    ...rest
  } = props;
  const label = boundedText(sourceLabel, MAX_KEYBOARD_LEGEND_LABEL_LENGTH, "keyboard shortcuts");
  const safeColumns = boundedColumns(columns);
  const isExpanded = expanded ?? focused ?? true;
  const source =
    inspection === undefined ? normalizeItems(items ?? []) : itemsFromInspection(inspection);
  const itemLimit = boundedItemLimit(maxItems);
  const visibleItems = source.items.slice(0, itemLimit);
  const truncated = source.truncated || source.items.length > visibleItems.length;
  const entries =
    visibleItems.length === 0
      ? [
          NativeText({
            text: boundedText(emptyLabel, MAX_KEYBOARD_LEGEND_LABEL_LENGTH, "no shortcuts"),
          }),
        ]
      : renderLegendEntries(visibleItems, source.layerOrder, isExpanded, safeColumns, showLayers);
  if (truncated) {
    entries.push(
      NativeText({
        text: boundedText(
          truncatedLabel,
          MAX_KEYBOARD_LEGEND_LABEL_LENGTH,
          "some shortcuts omitted",
        ),
        style: { paint: { emphasis: ["dim"] } },
        semantics: {
          role: "status",
          name: "keyboard shortcut limit",
          value: "some shortcuts omitted",
          live: "polite",
        },
      }),
    );
  }
  const value = `${String(visibleItems.length)} shortcuts${truncated ? "; some omitted" : ""}`;
  return NativeView(
    cleanProps({
      ...rest,
      children: children ?? entries,
      label,
      style: legendStyle(rest.style, isExpanded),
      semantics: legendSemantics(rest.semantics, label, isExpanded, value),
    }),
  );
};

interface NormalizedLegendSource {
  readonly items: readonly KeyboardLegendItem[];
  readonly truncated: boolean;
  readonly layerOrder: readonly string[];
}

function itemsFromInspection(inspection: KeyboardLegendInspection): NormalizedLegendSource {
  const items: KeyboardLegendItem[] = [];
  const legend = inspection.legend;
  for (let index = 0; index < legend.length && index < MAX_KEYBOARD_LEGEND_ITEMS; index += 1) {
    const entry = legend[index];
    if (entry === undefined) continue;
    const keys = entry.routes
      .slice(0, MAX_KEYBOARD_LEGEND_ROUTES)
      .map((route) => boundedText(route.display, MAX_KEYBOARD_LEGEND_KEY_LENGTH, "unbound"));
    if (keys.length === 0) continue;
    items.push({
      label: entry.label,
      keys,
      active: entry.active,
      disabled: entry.disabled,
      layer: boundedText(entry.layer, MAX_KEYBOARD_LEGEND_LABEL_LENGTH, "default"),
    });
  }
  return {
    items,
    truncated: inspection.truncated || legend.length > MAX_KEYBOARD_LEGEND_ITEMS,
    layerOrder: inspection.layers?.map((layer) => layer.id) ?? [],
  };
}

function normalizeItems(items: readonly KeyboardLegendItem[]): NormalizedLegendSource {
  const normalized: KeyboardLegendItem[] = [];
  for (let index = 0; index < items.length && index < MAX_KEYBOARD_LEGEND_ITEMS; index += 1) {
    const item = items[index];
    if (item === undefined) continue;
    normalized.push({
      label: boundedText(item.label, MAX_KEYBOARD_LEGEND_LABEL_LENGTH, "shortcut"),
      keys: item.keys
        .slice(0, MAX_KEYBOARD_LEGEND_ROUTES)
        .map((key) => boundedText(key, MAX_KEYBOARD_LEGEND_KEY_LENGTH, "unbound")),
      ...(item.active === undefined ? {} : { active: item.active }),
      ...(item.disabled === undefined ? {} : { disabled: item.disabled }),
      ...(item.description === undefined
        ? {}
        : {
            description: boundedText(
              item.description,
              MAX_KEYBOARD_LEGEND_DESCRIPTION_LENGTH,
              "shortcut",
            ),
          }),
      ...(item.layer === undefined
        ? {}
        : { layer: boundedText(item.layer, MAX_KEYBOARD_LEGEND_LABEL_LENGTH, "default") }),
    });
  }
  return { items: normalized, truncated: items.length > MAX_KEYBOARD_LEGEND_ITEMS, layerOrder: [] };
}

function renderLegendEntries(
  items: readonly KeyboardLegendItem[],
  layerOrder: readonly string[],
  expanded: boolean,
  columns: number,
  showLayers: boolean,
): UIElement[] {
  if (!showLayers) return items.map((item) => legendItem(item, expanded, columns));
  const grouped = new Map<string, KeyboardLegendItem[]>();
  for (const item of items) {
    const layer = item.layer ?? "default";
    const group = grouped.get(layer);
    if (group === undefined) grouped.set(layer, [item]);
    else group.push(item);
  }
  const order: string[] = [];
  for (const layer of layerOrder) {
    if (grouped.has(layer)) order.push(layer);
  }
  for (const layer of grouped.keys()) {
    if (!order.includes(layer)) order.push(layer);
  }
  const entries: UIElement[] = [];
  for (const layer of order) {
    const group = grouped.get(layer);
    if (group === undefined) continue;
    entries.push(layerHeading(layer, group.length, columns));
    entries.push(...group.map((item) => legendItem(item, expanded, columns)));
  }
  return entries;
}

function layerHeading(layer: string, count: number, columns: number): UIElement {
  const label = boundedText(layer, MAX_KEYBOARD_LEGEND_LABEL_LENGTH, "default");
  const text = wrapText(`${label} (${String(count)})`, columns);
  return NativeText({
    text,
    style: { paint: { emphasis: ["bold"] } },
    semantics: {
      role: "heading",
      name: label,
      value: `${String(count)} shortcuts`,
    },
  });
}

function legendItem(item: KeyboardLegendItem, expanded: boolean, columns: number): UIElement {
  const keys = item.keys.length === 0 ? "unbound" : item.keys.join(" / ");
  const label = boundedText(item.label, MAX_KEYBOARD_LEGEND_LABEL_LENGTH, "shortcut");
  const visual = wrapText(expanded ? `${keys}  ${label}` : `${keys} ${label}`, columns);
  const disabled = item.disabled === true;
  const active = item.active === true;
  const state = {
    ...(item.disabled === undefined ? {} : { disabled }),
    ...(item.active === undefined ? {} : { selected: active }),
  };
  const semantics: UISemantics = {
    role: "listitem",
    name: label,
    value: boundedText(keys, MAX_KEYBOARD_LEGEND_KEY_LENGTH, "unbound"),
    ...(item.description === undefined ? {} : { description: item.description }),
    ...(Object.keys(state).length === 0 ? {} : { state }),
  };
  const paint = active
    ? { foreground: "accent", emphasis: ["bold"] as const }
    : disabled
      ? { foreground: "muted", emphasis: ["dim"] as const }
      : undefined;
  const style: UIStyle = {
    layout: {
      direction: "row",
      width: { kind: "percent", basisPoints: 10_000 },
      overflow: "clip",
    },
    interaction: { disabled, focusable: false },
    ...(paint === undefined ? {} : { paint }),
  };
  return NativeView(
    cleanProps({
      children: NativeText({ text: visual }),
      label,
      style,
      semantics,
    }),
  );
}

function legendStyle(style: UIStyle | undefined, expanded: boolean): UIStyle {
  return mergeLayout(style, {
    direction: expanded ? "column" : "row",
    width: style?.layout?.width ?? { kind: "percent", basisPoints: 10_000 },
    overflow: style?.layout?.overflow ?? (expanded ? "clip" : "scroll"),
  });
}

function legendSemantics(
  source: UISemantics | undefined,
  label: string,
  expanded: boolean,
  value: string,
): UISemantics {
  return {
    ...source,
    role: "list",
    name: source?.name ?? label,
    value: source?.value ?? value,
    state: { ...source?.state, expanded },
  };
}

function boundedColumns(value: number | undefined): number {
  if (value === undefined) return DEFAULT_KEYBOARD_LEGEND_COLUMNS;
  if (!Number.isSafeInteger(value)) return 1;
  return Math.max(1, Math.min(MAX_KEYBOARD_LEGEND_COLUMNS, value));
}

function boundedItemLimit(value: number | undefined): number {
  if (value === undefined) return MAX_KEYBOARD_LEGEND_ITEMS;
  if (!Number.isSafeInteger(value)) return 1;
  return Math.max(1, Math.min(MAX_KEYBOARD_LEGEND_ITEMS, value));
}

function boundedText(value: string, maximum: number, fallback: string): string {
  const normalized = value.replace(/[\r\n]+/gu, " ").trim();
  if (normalized.length === 0) return fallback;
  if (normalized.length <= maximum) return normalized;
  return Array.from(normalized).slice(0, maximum).join("");
}

function wrapText(value: string, columns: number): string {
  if (Array.from(value).length <= columns) return value;
  const words = value.split(" ");
  const lines: string[] = [];
  let line = "";
  for (const word of words) {
    if (word.length === 0) continue;
    if (line.length > 0 && line.length + word.length + 1 > columns) {
      lines.push(line);
      line = "";
    }
    if (word.length > columns) {
      if (line.length > 0) {
        lines.push(line);
        line = "";
      }
      const chunks = Array.from(word);
      while (chunks.length > columns) lines.push(chunks.splice(0, columns).join(""));
      line = chunks.join("");
      continue;
    }
    line = line.length === 0 ? word : `${line} ${word}`;
  }
  if (line.length > 0) lines.push(line);
  return lines.join("\n");
}
