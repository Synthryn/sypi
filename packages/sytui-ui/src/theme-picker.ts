import {
  truncateGraphemes,
  truncateToCells,
  type StyleEnvironment,
  type StyleTheme,
} from "@sytui/core";
import { View as NativeView, type UICommonProps, type UIElement } from "@sytui/jsx";

import { createActionBinding } from "./actions.ts";
import { mergeInteraction, mergeLayout, withRole, withSelection } from "./component-helpers.ts";
import {
  cleanProps,
  collectionItemKeys,
  scopedNodeId,
  scopedView,
  selectionNavigationBindings,
} from "./component-utils.ts";
import { Text } from "./controls.ts";
import type { CatalogueComponent } from "./component-types.ts";
import { mergeUIClassName, UI_THEME_CLASS_NAMES } from "./theme.ts";
import { withResponsiveColumns } from "./responsive.ts";

export const DEFAULT_THEME_PICKER_COLUMNS = 80;
export const MAX_THEME_PICKER_COLUMNS = 32_768;
export const MAX_THEME_PICKER_ITEMS = 128;
export const MAX_THEME_PICKER_LABEL_LENGTH = 4_096;
export const MAX_THEME_PICKER_TOKENS = 16;
export const MAX_THEME_PICKER_GLYPHS = 16;

/** A named theme supplied by an application or extension. */
export interface ThemePickerOption {
  readonly id: string;
  readonly label: string;
  readonly theme: StyleTheme;
  readonly description?: string;
  readonly disabled?: boolean;
}

export interface ThemePreviewProps extends UICommonProps {
  readonly theme: StyleTheme;
  readonly label?: string;
  /** Environment facts are shown textually so previews survive NO_COLOR. */
  readonly environment?: StyleEnvironment;
  readonly maxTokens?: number;
  readonly maxGlyphs?: number;
}

export interface ThemePickerProps extends UICommonProps {
  readonly themes: readonly ThemePickerOption[];
  readonly selectedId?: string;
  readonly label?: string;
  readonly columns?: number;
  readonly maxItems?: number;
  readonly selectCommandId?: string;
  readonly showPreview?: boolean;
  readonly environment?: StyleEnvironment;
  readonly reducedMotion?: boolean;
}

/** A compact semantic theme swatch with a textual fallback for no-colour hosts. */
export const ThemePreview: CatalogueComponent<ThemePreviewProps> = (
  props: ThemePreviewProps,
): UIElement => {
  const { children, theme, label: sourceLabel, environment, maxTokens, maxGlyphs, ...rest } = props;
  const label = boundedText(
    sourceLabel ?? `${theme.id} preview`,
    MAX_THEME_PICKER_LABEL_LENGTH,
    "theme preview",
  );
  const tokenLimit = boundedCount(maxTokens, MAX_THEME_PICKER_TOKENS);
  const glyphLimit = boundedCount(maxGlyphs, MAX_THEME_PICKER_GLYPHS);
  const tokens = safeEntries(theme.tokens, tokenLimit);
  const glyphs = safeEntries(theme.glyphs, glyphLimit);
  const noColor = environment?.noColor === true;
  const ascii = environment?.ascii === true;
  const motion = environment?.reducedMotion === true;
  const metadata = [
    `mode ${theme.mode}`,
    `colors ${theme.colorDepth}`,
    ...(noColor ? ["no color"] : []),
    ...(ascii ? ["ascii glyphs"] : []),
    ...(motion ? ["reduced motion"] : []),
  ].join(", ");
  const tokenLines = tokens.map(([name, value]) =>
    Text({ text: `${name}: ${value}`, className: tokenClass(name) }),
  );
  const glyphLines = glyphs.map(([name, value]) =>
    Text({ text: `${name}: ${ascii ? value.ascii : value.unicode}`, tone: "muted" }),
  );
  return NativeView(
    cleanProps({
      ...rest,
      children: [
        Text({
          text: boundedText(theme.id, MAX_THEME_PICKER_LABEL_LENGTH, "theme"),
          tone: "accent",
        }),
        Text({ text: metadata, tone: "muted" }),
        ...(tokenLines.length === 0
          ? [Text({ text: "no color tokens", tone: "muted" })]
          : tokenLines),
        ...(glyphLines.length === 0
          ? []
          : [Text({ text: `glyphs: ${glyphLines.length}`, tone: "muted" }), ...glyphLines]),
        ...(children === undefined ? [] : [children]),
      ],
      className: mergeUIClassName(
        rest.style?.recipe === undefined ? UI_THEME_CLASS_NAMES["ui-panel"] : undefined,
        rest.className,
      ),
      label,
      style: mergeLayout(rest.style, { direction: "column", overflow: "clip" }),
      semantics: withRole(
        {
          ...rest.semantics,
          value: metadata,
          description: noColor
            ? "theme preview; colour is disabled; state is represented by text"
            : motion
              ? "theme preview; static presentation"
              : "theme preview",
        },
        "region",
        label,
      ),
    }),
  );
};

/** A controlled, keyboard- and pointer-navigable theme chooser. */
export const ThemePicker: CatalogueComponent<ThemePickerProps> = (
  props: ThemePickerProps,
): UIElement => {
  if (props.columns === undefined) {
    return withResponsiveColumns(props, (resolvedProps) => ThemePicker(resolvedProps));
  }
  const {
    children,
    themes,
    selectedId,
    label: sourceLabel = "themes",
    columns,
    maxItems,
    selectCommandId = "theme.select",
    showPreview = true,
    environment,
    reducedMotion = environment?.reducedMotion === true,
    className: sourceClassName,
    ...rest
  } = props;
  const label = boundedText(sourceLabel, MAX_THEME_PICKER_LABEL_LENGTH, "themes");
  const safeColumns = boundedColumns(columns);
  const options = themes.slice(0, boundedCount(maxItems, MAX_THEME_PICKER_ITEMS));
  const selectedIndex = activeThemeIndex(options, selectedId);
  const selected = selectedIndex < 0 ? undefined : options[selectedIndex];
  const optionKeys = collectionItemKeys(options.map((option) => option.id));
  const rows = options.map((option, index) =>
    themeOptionRow(
      option,
      index,
      selectedIndex,
      safeColumns,
      selectCommandId,
      label,
      reducedMotion,
      rest.id,
      optionKeys[index],
    ),
  );
  if (rows.length === 0) rows.push(Text({ text: "no themes", tone: "muted" }));
  const preview =
    showPreview && selected !== undefined
      ? [ThemePreview({ theme: selected.theme, environment, label: `${selected.label} preview` })]
      : [];
  return NativeView(
    cleanProps({
      ...rest,
      children: [...rows, ...preview, ...(children === undefined ? [] : [children])],
      className: mergeUIClassName(
        rest.style?.recipe === undefined ? UI_THEME_CLASS_NAMES["ui-menu"] : undefined,
        sourceClassName,
      ),
      label,
      style: mergeInteraction(mergeLayout(rest.style, { direction: "column", overflow: "clip" }), {
        disabled: options.length === 0,
        focusable: false,
      }),
      semantics: withRole(
        {
          ...rest.semantics,
          value: selected === undefined ? "no theme selected" : selected.label,
          description: reducedMotion
            ? "choose a theme with keyboard or pointer; static presentation"
            : "choose a theme with keyboard or pointer",
        },
        "listbox",
        label,
      ),
    }),
  );
};

function themeOptionRow(
  option: ThemePickerOption,
  index: number,
  selectedIndex: number,
  columns: number,
  selectCommandId: string,
  parentLabel: string,
  reducedMotion: boolean,
  ownerId: UICommonProps["id"],
  itemKey: UICommonProps["id"],
): UIElement {
  const selected = index === selectedIndex;
  const disabled = option.disabled === true;
  const description =
    option.description === undefined
      ? undefined
      : boundedText(option.description, MAX_THEME_PICKER_LABEL_LENGTH, "theme");
  const title = boundedText(option.label, MAX_THEME_PICKER_LABEL_LENGTH, "theme");
  const suffix = description === undefined ? "" : ` — ${description}`;
  const text = `${selected ? ">" : " "} ${title}${suffix}`;
  const actionId = scopedNodeId(ownerId, "theme-option-action", itemKey, index);
  const action = createActionBinding({
    ...(actionId === undefined ? {} : { actionId }),
    commandId: selectCommandId,
    title: `select ${title}`,
    disabled,
    keyboardRoutes: [{ keys: ["Enter"] }, { keys: [" "] }],
    pointerRoutes: [{ gesture: "activate", button: "primary" }],
  });
  return scopedView(
    cleanProps({
      children: [Text({ text: fitColumns(text, columns) })],
      className: mergeUIClassName(
        selected ? "selected:bg-selection focus:bg-focus" : "hover:bg-focus",
        disabled ? "dim fg-muted" : undefined,
      ),
      style: mergeInteraction(mergeLayout(undefined, { direction: "row", overflow: "clip" }), {
        disabled,
        focusable: selected && !disabled,
      }),
      semantics: withRole(
        withSelection(
          {
            name: title,
            value: option.id,
            ...(description === undefined ? {} : { description }),
            ...(reducedMotion ? { live: "off" as const } : {}),
          },
          selected,
          disabled,
        ),
        "option",
        title,
      ),
      bindings: [
        action,
        ...(selected && !disabled ? selectionNavigationBindings(parentLabel, false) : []),
      ],
    }),
    ownerId,
    "theme-option",
    itemKey,
    index,
  );
}

function activeThemeIndex(
  options: readonly ThemePickerOption[],
  selectedId: string | undefined,
): number {
  if (selectedId !== undefined) {
    const requested = options.findIndex(
      (option) => option.id === selectedId && option.disabled !== true,
    );
    if (requested >= 0) return requested;
  }
  return options.findIndex((option) => option.disabled !== true);
}

function safeEntries<T>(
  source: Readonly<Record<string, T>>,
  limit: number,
): readonly (readonly [string, T])[] {
  return Object.entries(source)
    .slice(0, limit)
    .filter((entry): entry is [string, T] => entry[0].length > 0 && entry[1] !== undefined);
}

function tokenClass(name: string) {
  return name === "danger" ? "fg-danger" : name === "success" ? "fg-success" : "fg-text";
}

function fitColumns(value: string, columns: number): string {
  const bounded = Math.max(20, Math.min(MAX_THEME_PICKER_COLUMNS, columns));
  return truncateToCells(value, bounded, "…");
}

function boundedCount(value: number | undefined, maximum: number): number {
  if (value === undefined || !Number.isSafeInteger(value)) return maximum;
  return Math.max(1, Math.min(maximum, value));
}

function boundedColumns(value: number | undefined): number {
  if (value === undefined || !Number.isSafeInteger(value)) return DEFAULT_THEME_PICKER_COLUMNS;
  return Math.max(20, Math.min(MAX_THEME_PICKER_COLUMNS, value));
}

function boundedText(value: string | undefined, maximum: number, fallback: string): string {
  const source = value === undefined || value.trim().length === 0 ? fallback : value;
  if (source.length <= maximum) return source;
  const prefix = truncateGraphemes(source, Math.max(1, maximum - 1));
  return `${prefix}…`;
}
