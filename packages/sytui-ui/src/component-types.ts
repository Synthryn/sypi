import type {
  InputProps as NativeInputProps,
  TextProps as NativeTextProps,
  UIChild,
  UICommonProps,
  UIElement,
  UIKey,
  UISemantics,
} from "@sytui/jsx";
import type {
  ComboboxController,
  ContextMenuController,
  DialogController,
  ListController,
  MenuController,
  TableController,
  TabsController,
  TextInputController,
} from "@sytui/controllers";
import type { UIThemeGlyphProps } from "./theme.ts";

type ExactCatalogueProps<Shape extends object, Input extends Shape> =
  Exclude<keyof Input, keyof Shape> extends never ? Input : never;

/**
 * Exact callable contract shared by public catalogue components.
 *
 * The generic input preserves literal inference for callers while the
 * conditional closes excess keys on both literals and variables. Implementing
 * components can still accept their normalized `Props` shape when assigned to
 * this contract; runtime extension records therefore remain an internal
 * normalization seam rather than leaking into the public declarations.
 */
export type CatalogueComponent<Props extends object> = <Input extends Props>(
  props: ExactCatalogueProps<Props, Input>,
) => UIElement;

export interface StackProps extends UICommonProps {
  /** Accessible name for the stack boundary when it is exposed as a region. */
  readonly label?: string;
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
  /** Terminal width used to switch the horizontal bar to a vertical command strip. */
  readonly columns?: number;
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
    /** Accessible name for a text surface when it participates in a composite. */
    readonly label?: string;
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
  /** Optional visual label; the semantic label remains the accessible name. */
  readonly displayLabel?: string;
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

export interface SegmentedControlItem {
  readonly id: UIKey;
  readonly label: string;
  /** Optional compact visual label; the semantic label remains accessible. */
  readonly displayLabel?: string;
  readonly disabled?: boolean;
  readonly selected?: boolean;
  readonly commandId?: string;
}

export interface SegmentedControlProps extends UICommonProps {
  readonly label?: string;
  readonly items: readonly SegmentedControlItem[];
  readonly activeId?: UIKey;
  readonly emptyLabel?: string;
  readonly orientation?: "horizontal" | "vertical";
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
  /** Maximum number of rows materialized around the active item. */
  readonly maxVisibleItems?: number;
  /** Adds arrow/Home/End routes to each enabled item. */
  readonly navigation?: boolean;
  /** Command used by the list viewport's pointer-wheel route. */
  readonly scrollCommandId?: string;
  /** Optional headless selection state used when item identity matches. */
  readonly controller?: ListController;
}

/** A menu item uses stable identity so action dispatch can avoid index plumbing. */
export type MenuItem = ListItem;

export interface MenuProps extends UICommonProps {
  readonly label?: string;
  readonly items: readonly MenuItem[];
  readonly selectedId?: UIKey;
  readonly emptyLabel?: string;
  /** Keeps the menu mounted while its items are being resolved. */
  readonly loading?: boolean;
  /** Adds arrow/Home/End routes to the active menu item. */
  readonly navigation?: boolean;
  /** Optional headless menu selection state. */
  readonly controller?: MenuController;
  readonly selectCommandId?: string;
  readonly closeCommandId?: string;
  /** Semantic surface role; listboxes expose options instead of menuitems. */
  readonly role?: "menu" | "listbox";
}

/** A query-driven single-choice menu surface. Items may be pre-filtered by the caller. */
export interface ComboboxProps extends UICommonProps {
  readonly label?: string;
  readonly items: readonly MenuItem[];
  readonly selectedId?: UIKey;
  readonly query?: string;
  readonly open?: boolean;
  readonly placeholder?: string;
  readonly emptyLabel?: string;
  /** Keeps the option surface mounted while its matches are resolving. */
  readonly loading?: boolean;
  /** Validation or loading failure text shown below the control. */
  readonly error?: string;
  readonly disabled?: boolean;
  readonly controller?: ComboboxController;
  readonly openCommandId?: string;
  readonly closeCommandId?: string;
  readonly selectCommandId?: string;
}

/** A controlled context-triggered menu with a semantic menu popover. */
export interface ContextMenuProps extends UICommonProps {
  readonly label?: string;
  readonly items: readonly MenuItem[];
  readonly selectedId?: UIKey;
  readonly open?: boolean;
  readonly emptyLabel?: string;
  /** Keeps the context surface mounted while its actions are being resolved. */
  readonly loading?: boolean;
  readonly anchorId?: UIKey;
  readonly controller?: ContextMenuController;
  readonly openCommandId?: string;
  readonly closeCommandId?: string;
  readonly selectCommandId?: string;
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
  /** Terminal width used to choose the structural table variant. */
  readonly viewportColumns?: number;
  readonly selectedId?: UIKey;
  /** Maximum number of body rows materialized around the active row. */
  readonly maxVisibleItems?: number;
  readonly rowCommandId?: string;
  readonly emptyLabel?: string;
  /** Adds arrow/Home/End routes to each enabled row. */
  readonly navigation?: boolean;
  /** Optional headless selection state used when row identity matches. */
  readonly controller?: TableController;
}

export type PopoverRole = "dialog" | "listbox" | "menu" | "region";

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
  /** Terminal width used to keep the editor's narrow layout linear and reachable. */
  readonly columns?: number;
  readonly saveCommandId?: string;
  readonly cancelCommandId?: string;
  /** Optional headless input state; the controller never enters scene props. */
  readonly controller?: TextInputController;
  /** UTF-16 caret offset used to project the focused terminal cursor. */
  readonly cursor?: number;
  /** Optional browser-style selection range in UTF-16 offsets. */
  readonly selectionStart?: number;
  readonly selectionEnd?: number;
  readonly selection?: Readonly<{ readonly start?: number; readonly end?: number }>;
}
