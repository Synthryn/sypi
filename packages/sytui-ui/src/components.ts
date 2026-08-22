import {
  Input as NativeInput,
  Overlay as NativeOverlay,
  Text as NativeText,
  View as NativeView,
  type InputProps as NativeInputProps,
  type TextProps as NativeTextProps,
  type UICommonProps,
  type UIChild,
  type UIActionBinding,
  type UIElement,
  type UIKey,
  type UIProps,
  type UILayoutStyle,
  type UIPaintStyle,
  type UISemantics,
  type UIStyle,
} from "@sytui/jsx";
import type {
  DialogController,
  ListController,
  TableController,
  TabsController,
  TextInputController,
} from "@sytui/controllers";
import { createActionBinding } from "./actions.ts";
import { matchingSelectionSnapshot } from "./controllers.ts";
import { UI_THEME_GLYPHS, type UIThemeGlyphProps } from "./theme.ts";

export interface StackProps extends UICommonProps {
  readonly direction?: "column" | "row";
  readonly gap?: number;
}

export interface SidebarProps extends UICommonProps {
  readonly label?: string;
  readonly width?: number;
  /** Keep the rail compact until the caller's focus model expands it. */
  readonly expanded?: boolean;
  /** Width used while `expanded` is false. Defaults to three cells. */
  readonly collapsedWidth?: number;
}

export interface NavbarProps extends UICommonProps {
  readonly label?: string;
}

export interface PanelProps extends UICommonProps {
  readonly label?: string;
}

export interface FocusableProps extends UICommonProps {
  readonly label?: string;
  readonly role?: UISemantics["role"];
  readonly disabled?: boolean;
}

export interface ButtonProps extends FocusableProps {
  readonly commandId?: string;
}

export type TextProps = NativeTextProps &
  UIThemeGlyphProps & {
    readonly tone?: "default" | "muted" | "accent" | "danger" | "success";
  };

export interface InputProps extends NativeInputProps {
  readonly label?: string;
  readonly disabled?: boolean;
  /** Optional headless input state; the controller never enters scene props. */
  readonly controller?: TextInputController;
}

export interface TabItem {
  readonly id: UIKey;
  readonly label: string;
  readonly panel?: UIChild;
  readonly disabled?: boolean;
  readonly selected?: boolean;
  readonly commandId?: string;
}

export interface TabsProps extends UICommonProps {
  readonly label?: string;
  readonly items: readonly TabItem[];
  readonly activeId?: UIKey;
  readonly emptyLabel?: string;
  /** Optional headless selection state used when item identity matches. */
  readonly controller?: TabsController;
}

export interface ListItem {
  readonly id: UIKey;
  readonly label: string;
  readonly description?: string;
  readonly disabled?: boolean;
  readonly selected?: boolean;
  readonly commandId?: string;
}

export interface ListProps extends UICommonProps {
  readonly label?: string;
  readonly items: readonly ListItem[];
  readonly selectedId?: UIKey;
  readonly emptyLabel?: string;
  /** Optional headless selection state used when item identity matches. */
  readonly controller?: ListController;
}

export type TableCell = string | number | bigint;

export interface TableColumn {
  readonly id: string;
  readonly label: string;
}

export interface TableRow {
  readonly id: UIKey;
  readonly cells: readonly TableCell[];
  readonly disabled?: boolean;
  readonly selected?: boolean;
  readonly commandId?: string;
}

export interface TableProps extends UICommonProps {
  readonly label?: string;
  readonly columns: readonly TableColumn[];
  readonly rows: readonly TableRow[];
  readonly selectedId?: UIKey;
  readonly rowCommandId?: string;
  readonly emptyLabel?: string;
  /** Optional headless selection state used when row identity matches. */
  readonly controller?: TableController;
}

export type PopoverRole = "dialog" | "menu" | "region";

export interface PopoverProps extends UICommonProps {
  readonly label?: string;
  readonly description?: string;
  readonly open?: boolean;
  readonly dismissible?: boolean;
  readonly role?: PopoverRole;
  /** Visual layer used by the overlay; popovers may opt into modal trapping. */
  readonly layer?: "popover" | "modal";
  readonly anchorId?: UIKey;
  readonly closeCommandId?: string;
  /** Optional dialog lifecycle state; closed controllers render no content. */
  readonly controller?: DialogController;
}

export interface EditorProps extends UICommonProps {
  readonly label?: string;
  readonly value?: string;
  readonly placeholder?: string;
  readonly disabled?: boolean;
  readonly height?: number;
  readonly saveCommandId?: string;
  readonly cancelCommandId?: string;
  /** Optional headless input state; the controller never enters scene props. */
  readonly controller?: TextInputController;
}

export const Stack = (props: StackProps): UIElement => {
  const { children, direction = "column", gap, ...rest } = props;
  return NativeView(
    cleanProps({
      ...rest,
      children,
      style: mergeLayout(rest.style, { direction, ...(gap === undefined ? {} : { gap }) }),
    }),
  );
};

export const Sidebar = (props: SidebarProps): UIElement => {
  const { children, label = "sidebar", width = 24, expanded, collapsedWidth = 3, ...rest } = props;
  const isExpanded = expanded ?? true;
  const effectiveWidth = isExpanded ? width : Math.min(width, collapsedWidth);
  return NativeView(
    cleanProps({
      ...rest,
      children,
      label,
      style: mergeLayout(rest.style, { direction: "column", width: cells(effectiveWidth) }),
      semantics: withRole(
        expanded === undefined ? rest.semantics : withExpanded(rest.semantics, isExpanded),
        "list",
        label,
      ),
    }),
  );
};

export const Navbar = (props: NavbarProps): UIElement => {
  const { children, label = "navigation", ...rest } = props;
  return NativeView(
    cleanProps({
      ...rest,
      children,
      label,
      style: mergeLayout(rest.style, { direction: "row", height: cells(1) }),
      semantics: withRole(rest.semantics, "application", label),
    }),
  );
};

export const Panel = (props: PanelProps): UIElement => {
  const { children, label = "panel", ...rest } = props;
  return NativeView(
    cleanProps({
      ...rest,
      children,
      label,
      style: mergeLayout(rest.style, { direction: "column" }),
      semantics: withRole(rest.semantics, "region", label),
    }),
  );
};

export const Focusable = (props: FocusableProps): UIElement => {
  const { children, label = "focusable", role = "region", disabled = false, ...rest } = props;
  return NativeView(
    cleanProps({
      ...rest,
      children,
      label,
      style: mergeInteraction(rest.style, { disabled, focusable: true }),
      semantics: withRole(withDisabled(rest.semantics, disabled), role, label),
    }),
  );
};

export const Button = (props: ButtonProps): UIElement => {
  const {
    children,
    label = "button",
    role = "button",
    disabled = false,
    commandId = "button.activate",
    bindings,
    ...rest
  } = props;
  return NativeView(
    cleanProps({
      ...rest,
      children,
      label,
      style: mergeInteraction(rest.style, { disabled, focusable: true }),
      semantics: withRole(withDisabled(rest.semantics, disabled), role, label),
      bindings:
        bindings ??
        Object.freeze([
          {
            commandId,
            title: label,
            disabled,
            keyboardRoutes: Object.freeze([
              { keys: Object.freeze(["Enter"]) },
              { keys: Object.freeze([" "]) },
            ]),
            pointerRoutes: Object.freeze([{ gesture: "activate", button: "primary" }]),
          },
        ]),
    }),
  );
};

export const Text = (props: TextProps): UIElement => {
  const { tone = "default", ...rest } = props;
  const style =
    tone === "muted"
      ? mergePaint(rest.style, {
          emphasis: appendEmphasis(rest.style?.paint?.emphasis, "dim"),
        })
      : (() => {
          const foreground =
            tone === "accent"
              ? "cyan"
              : tone === "danger"
                ? "red"
                : tone === "success"
                  ? "green"
                  : undefined;
          return foreground === undefined ? rest.style : mergePaint(rest.style, { foreground });
        })();
  return NativeText(cleanProps({ ...rest, style }));
};

export const Input = (props: InputProps): UIElement => {
  const { label = "input", disabled = false, controller, ...rest } = props;
  const value = controller?.snapshot.value ?? rest.value;
  return NativeInput(
    cleanProps({
      ...rest,
      value,
      style: mergeInteraction(rest.style, { disabled, focusable: true }),
      semantics: withRole(
        withValue(withDisabled(rest.semantics, disabled), value),
        "textbox",
        label,
      ),
      bindings:
        rest.bindings ??
        Object.freeze([
          {
            commandId: "input.focus",
            title: "focus input",
            disabled,
            keyboardRoutes: Object.freeze([{ keys: Object.freeze(["Enter"]) }]),
            pointerRoutes: Object.freeze([{ gesture: "activate", button: "primary" }]),
          },
        ]),
    }),
  );
};

/** A browser-style tab strip with an active, focusable panel. */
export const Tabs = (props: TabsProps): UIElement => {
  const {
    children,
    items,
    activeId,
    emptyLabel = "no tabs",
    label = "tabs",
    controller,
    ...rest
  } = props;
  const selection =
    controller === undefined
      ? undefined
      : matchingSelectionSnapshot(
          controller.snapshot,
          items.map((item) => item.id),
        );
  const activeIndex = activeTabIndex(items, activeId, selection?.activeIndex);
  const active = activeIndex < 0 ? undefined : items[activeIndex];
  const tabChildren = items.map((item, index) => {
    const disabled = item.disabled === true;
    const selected = !disabled && activeIndex === index;
    return NativeView(
      cleanProps({
        id: item.id,
        bindings: actionBindings(
          item.commandId ?? "tabs.select",
          `select ${item.label}`,
          disabled,
          ["Enter", " "],
          item.id,
        ),
        label: item.label,
        children: selected
          ? [selectionMarker(), Text({ text: item.label })]
          : Text({ text: item.label }),
        style: mergeInteraction(
          mergeLayout(undefined, { direction: "row", width: fraction(1), overflow: "clip" }),
          { disabled, focusable: true },
        ),
        semantics: withRole(
          withTabState({ name: item.label }, selected, disabled),
          "tab",
          item.label,
        ),
      }),
    );
  });
  const tabList = NativeView(
    cleanProps({
      label: `${label} list`,
      children: tabChildren,
      style: mergeLayout(undefined, { direction: "row", gap: 1, overflow: "scroll" }),
      semantics: withRole({ value: active?.label ?? emptyLabel }, "tablist", `${label} list`),
    }),
  );
  const panel = NativeView(
    cleanProps({
      ...(rest.id === undefined ? {} : { id: `${String(rest.id)}:panel` }),
      label: active?.label ?? `${label} panel`,
      children: active?.panel ?? children ?? Text({ text: emptyLabel, tone: "muted" }),
      style: mergeLayout(undefined, { overflow: "clip" }),
      semantics: withRole(
        { value: active?.label ?? emptyLabel },
        "tabpanel",
        active?.label ?? `${label} panel`,
      ),
    }),
  );
  return NativeView(
    cleanProps({
      ...rest,
      children: [tabList, panel],
      label,
      style: mergeLayout(rest.style, { direction: "column", overflow: "clip" }),
      semantics: withRole(rest.semantics, "region", label),
    }),
  );
};

/** A selectable, focusable list whose items remain safe at narrow widths. */
export const List = (props: ListProps): UIElement => {
  const {
    children,
    items,
    selectedId,
    emptyLabel = "no items",
    label = "list",
    controller,
    ...rest
  } = props;
  const selection =
    controller === undefined
      ? undefined
      : matchingSelectionSnapshot(
          controller.snapshot,
          items.map((item) => item.id),
        );
  const itemChildren = items.map((item, index) => {
    const disabled = item.disabled === true;
    const selected =
      !disabled &&
      (selection?.selectedIndices.includes(index) ??
        (selectedId === undefined ? item.selected === true : sameKey(item.id, selectedId)));
    return NativeView(
      cleanProps({
        id: item.id,
        label: item.label,
        children: [
          selected ? selectionLine(item.label) : Text({ text: item.label }),
          ...(item.description === undefined
            ? []
            : [Text({ text: item.description, tone: "muted" })]),
        ],
        style: mergeInteraction(mergeLayout(undefined, { direction: "column", overflow: "clip" }), {
          disabled,
          focusable: true,
        }),
        semantics: withRole(
          withSelection(
            item.description === undefined ? undefined : { description: item.description },
            selected,
            disabled,
          ),
          "listitem",
          item.label,
        ),
        bindings: actionBindings(
          item.commandId ?? "list.select",
          `select ${item.label}`,
          disabled,
          ["Enter", " "],
          item.id,
        ),
      }),
    );
  });
  const visibleChildren =
    itemChildren.length === 0 ? [Text({ text: emptyLabel, tone: "muted" })] : itemChildren;
  return NativeView(
    cleanProps({
      ...rest,
      label,
      children: [...visibleChildren, ...(children === undefined ? [] : [children])],
      style: mergeLayout(rest.style, { direction: "column", overflow: "clip" }),
      semantics: withRole(rest.semantics, "list", label),
    }),
  );
};

/** A responsive grid that divides columns into equal, clipped cell tracks. */
export const Table = (props: TableProps): UIElement => {
  const {
    children,
    columns,
    rows,
    selectedId,
    rowCommandId = "table.select",
    emptyLabel = "no rows",
    label = "table",
    controller,
    ...rest
  } = props;
  const selection =
    controller === undefined
      ? undefined
      : matchingSelectionSnapshot(
          controller.snapshot,
          rows.map((row) => row.id),
        );
  const header = NativeView(
    cleanProps({
      label: `${label} columns`,
      children: columns.map((column) =>
        Text({ text: column.label, style: mergeLayout(undefined, cellLayout(columns.length)) }),
      ),
      style: mergeLayout(undefined, { direction: "row", overflow: "clip" }),
      semantics: withRole({}, "heading", `${label} columns`),
    }),
  );
  const rowChildren = rows.map((row, index) => {
    const disabled = row.disabled === true;
    const selected =
      !disabled &&
      (selection?.selectedIndices.includes(index) ??
        (selectedId === undefined ? row.selected === true : sameKey(row.id, selectedId)));
    const rowCells = columns.map((column, columnIndex) => {
      const text = tableCell(row.cells[columnIndex]);
      const style = cellLayout(columns.length);
      return selected && columnIndex === 0
        ? selectionCell(text, column.label, style)
        : Text({ text, label: column.label, style: mergeLayout(undefined, style) });
    });
    return NativeView(
      cleanProps({
        id: row.id,
        label: `row ${String(row.id)}`,
        children: rowCells,
        style: mergeInteraction(mergeLayout(undefined, { direction: "row", overflow: "clip" }), {
          disabled,
          focusable: true,
        }),
        semantics: withRole(
          withSelection({}, selected, disabled),
          "listitem",
          `row ${String(row.id)}`,
        ),
        bindings: actionBindings(
          row.commandId ?? rowCommandId,
          `select row ${String(row.id)}`,
          disabled,
          ["Enter", " "],
          row.id,
        ),
      }),
    );
  });
  return NativeView(
    cleanProps({
      ...rest,
      label,
      children: [
        header,
        ...(rowChildren.length === 0 ? [Text({ text: emptyLabel, tone: "muted" })] : rowChildren),
        ...(children === undefined ? [] : [children]),
      ],
      style: mergeLayout(rest.style, { direction: "column", overflow: "clip" }),
      semantics: withRole(rest.semantics, "grid", label),
    }),
  );
};

/** An opt-in popover overlay with a stable dialog/menu semantic surface. */
export const Popover = (props: PopoverProps): UIElement => {
  const {
    children,
    label = "popover",
    description,
    open = false,
    dismissible = false,
    role = "dialog",
    layer = "popover",
    anchorId,
    closeCommandId = "popover.close",
    controller,
    bindings,
    ...rest
  } = props;
  if (!(controller?.snapshot.open ?? open)) {
    return NativeView(
      cleanProps({
        ...rest,
        children: undefined,
        semantics: undefined,
        bindings: undefined,
        style: closedOverlayStyle(),
      }),
    );
  }
  const sourceSemantics = {
    ...rest.semantics,
    ...(description === undefined ? {} : { description }),
    ...(anchorId === undefined || rest.semantics?.relationships !== undefined
      ? {}
      : { relationships: [anchorId] }),
  };
  return NativeOverlay(
    cleanProps({
      ...rest,
      children,
      layer,
      style: mergeInteraction(
        mergeLayout(rest.style, {
          direction: rest.style?.layout?.direction ?? "column",
          overflow: rest.style?.layout?.overflow ?? "clip",
        }),
        {
          disabled: false,
          focusable: true,
        },
      ),
      semantics: withRole(sourceSemantics, role, label),
      bindings:
        bindings ?? (dismissible ? dismissBindings(closeCommandId, `close ${label}`) : undefined),
    }),
  );
};

/** A multiline, focusable editor with conventional save/cancel bindings. */
export const Editor = (props: EditorProps): UIElement => {
  const {
    children,
    label = "editor",
    value,
    placeholder,
    disabled = false,
    height,
    saveCommandId = "editor.save",
    cancelCommandId = "editor.cancel",
    controller,
    bindings,
    ...rest
  } = props;
  const controllerValue = controller?.snapshot.value;
  return NativeInput(
    cleanProps({
      ...rest,
      children,
      value: controllerValue ?? value,
      placeholder,
      multiline: true,
      style: mergeInteraction(
        mergeLayout(rest.style, {
          direction: "column",
          overflow: "clip",
          ...(height === undefined ? {} : { height: cells(height) }),
        }),
        { disabled, focusable: true },
      ),
      semantics: withRole(
        withValue(withDisabled(rest.semantics, disabled), controllerValue ?? value),
        "textbox",
        label,
      ),
      bindings: bindings ?? editorBindings(saveCommandId, cancelCommandId, disabled),
    }),
  );
};

function cells(value: number): Readonly<{ readonly kind: "cells"; readonly value: number }> {
  return Object.freeze({
    kind: "cells",
    value: Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0,
  });
}

function fraction(
  weight: number,
): Readonly<{ readonly kind: "fraction"; readonly weight: number }> {
  return Object.freeze({ kind: "fraction", weight: Math.max(1, Math.floor(weight)) });
}

function mergeLayout(style: UIStyle | undefined, patch: UILayoutStyle): UIStyle {
  return {
    ...style,
    layout: { ...style?.layout, ...patch },
  };
}

function mergeInteraction(
  style: UIStyle | undefined,
  patch: Readonly<{ readonly disabled: boolean; readonly focusable: boolean }>,
): UIStyle {
  return {
    ...style,
    interaction: { ...style?.interaction, ...patch },
  };
}

function closedOverlayStyle(): UIStyle {
  return {
    layout: {
      direction: "column",
      width: cells(0),
      height: cells(0),
      gap: 0,
      padding: 0,
      overflow: "clip",
    },
    interaction: { disabled: true, focusable: false, pointerEvents: "none" },
  };
}

function mergePaint(style: UIStyle | undefined, patch: UIPaintStyle): UIStyle {
  return { ...style, paint: { ...style?.paint, ...patch } };
}

function appendEmphasis(
  emphasis: UIPaintStyle["emphasis"],
  value: NonNullable<UIPaintStyle["emphasis"]>[number],
): NonNullable<UIPaintStyle["emphasis"]> {
  return emphasis?.includes(value) === true
    ? emphasis
    : Object.freeze([...(emphasis ?? []), value]);
}

/** A renderer-owned marker keeps selection visible without changing the label text. */
function selectionMarker(): UIElement {
  return Text({ text: UI_THEME_GLYPHS.selection.unicode, glyph: "selection" });
}

function selectionLine(label: string): UIElement {
  return NativeView(
    cleanProps({
      children: [selectionMarker(), Text({ text: label })],
      style: mergeLayout(undefined, { direction: "row", overflow: "clip" }),
    }),
  );
}

function selectionCell(text: string, label: string, style: UILayoutStyle): UIElement {
  return NativeView(
    cleanProps({
      children: [selectionMarker(), Text({ text, label })],
      style: mergeLayout(undefined, { ...style, direction: "row" }),
    }),
  );
}

function withRole(
  semantics: UISemanticsPatch | undefined,
  role: UISemantics["role"],
  fallbackName: string,
): UISemantics {
  return { ...semantics, role, name: semantics?.name ?? fallbackName };
}

type UISemanticsPatch = Omit<UISemantics, "role">;

function withDisabled(
  semantics: UISemanticsPatch | undefined,
  disabled: boolean,
): UISemanticsPatch | undefined {
  return { ...semantics, state: { ...semantics?.state, disabled } };
}

function withSelection(
  semantics: UISemanticsPatch | undefined,
  selected: boolean,
  disabled: boolean,
): UISemanticsPatch {
  return { ...semantics, state: { ...semantics?.state, disabled, selected } };
}

function withExpanded(
  semantics: UISemanticsPatch | undefined,
  expanded: boolean,
): UISemanticsPatch {
  return { ...semantics, state: { ...semantics?.state, expanded } };
}

function withTabState(
  semantics: UISemanticsPatch | undefined,
  selected: boolean,
  disabled: boolean,
): UISemanticsPatch {
  return { ...semantics, state: { ...semantics?.state, disabled, selected } };
}

function withValue(
  semantics: UISemanticsPatch | undefined,
  value: string | undefined,
): UISemanticsPatch | undefined {
  return value === undefined ? semantics : { ...semantics, value: semantics?.value ?? value };
}

function activeTabIndex(
  items: readonly TabItem[],
  activeId: UIKey | undefined,
  controllerIndex?: number,
): number {
  if (items.length === 0) return -1;
  if (
    controllerIndex !== undefined &&
    controllerIndex >= 0 &&
    controllerIndex < items.length &&
    items[controllerIndex]?.disabled !== true
  ) {
    return controllerIndex;
  }
  if (activeId !== undefined) {
    const requested = items.findIndex((item) => sameKey(item.id, activeId));
    if (requested >= 0 && items[requested]?.disabled !== true) return requested;
  }
  const selected = items.findIndex((item) => item.selected === true && item.disabled !== true);
  if (selected >= 0) return selected;
  const enabled = items.findIndex((item) => item.disabled !== true);
  return enabled;
}

function sameKey(left: UIKey, right: UIKey): boolean {
  return String(left) === String(right);
}

function cellLayout(columnCount: number): UILayoutStyle {
  return {
    width: fraction(columnCount > 0 ? 1 : 1),
    overflow: "clip",
  };
}

function tableCell(value: TableCell | undefined): string {
  return value === undefined ? "" : String(value);
}

function actionBindings(
  commandId: string,
  title: string,
  disabled: boolean,
  keys: readonly string[],
  actionId?: UIKey,
): readonly UIActionBinding[] {
  return Object.freeze([
    createActionBinding({
      ...(actionId === undefined ? {} : { actionId }),
      commandId,
      title,
      disabled,
      keyboardRoutes: Object.freeze(
        keys.map((key) => Object.freeze({ keys: Object.freeze([key]) })),
      ),
      pointerRoutes: Object.freeze([{ gesture: "activate", button: "primary" }]),
    }),
  ]);
}

function editorBindings(
  saveCommandId: string,
  cancelCommandId: string,
  disabled: boolean,
): readonly UIActionBinding[] {
  return Object.freeze([
    ...actionBindings("editor.focus", "focus editor", disabled, ["Enter"]),
    ...actionBindings(saveCommandId, "save editor", disabled, ["Control+S"]),
    ...actionBindings(cancelCommandId, "cancel editor", disabled, ["Escape"]),
  ]);
}

function dismissBindings(commandId: string, title: string): readonly UIActionBinding[] {
  return Object.freeze([
    createActionBinding({
      commandId,
      title,
      keyboardRoutes: Object.freeze([{ keys: Object.freeze(["Escape"]) }]),
      pointerRoutes: Object.freeze([
        Object.freeze({ gesture: "context" as const, button: "secondary" as const }),
      ]),
    }),
  ]);
}

function cleanProps(props: Readonly<Record<string, unknown>>): UIProps {
  const clean: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(props)) {
    if (value !== undefined) clean[key] = value;
  }
  return clean;
}
