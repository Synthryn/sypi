import type { UICommonProps, UIElement, UIKey } from "@sytui/jsx";
import type { ListController, TextInputController } from "@sytui/controllers";
import { Input } from "../controls.ts";
import { Stack } from "../layout.ts";
import { List, type ListProps } from "../list.ts";
import { Popover } from "../overlays.ts";
import { suffixedId } from "./shell-policy.ts";

export interface CommandPaletteItem {
  readonly id: UIKey;
  readonly label: string;
  readonly description?: string;
  readonly keywords?: readonly string[];
  readonly disabled?: boolean;
  readonly selected?: boolean;
  readonly commandId?: string;
}

export interface CommandPaletteProps extends UICommonProps {
  readonly items: readonly CommandPaletteItem[];
  readonly label?: string;
  readonly description?: string;
  readonly open?: boolean;
  readonly query?: string;
  readonly placeholder?: string;
  readonly queryLabel?: string;
  readonly selectedId?: UIKey;
  readonly controller?: ListController;
  readonly queryController?: TextInputController;
  readonly emptyLabel?: string;
  readonly closeCommandId?: string;
  readonly dismissible?: boolean;
}

/**
 * A controlled command surface. Filtering belongs to the caller: `items` is
 * already the visible result set, while `query` is the controlled input.
 */
export const CommandPalette = (props: CommandPaletteProps): UIElement => {
  const {
    children,
    items,
    label = "command palette",
    description = "search and run commands",
    open = false,
    query = "",
    placeholder = "type a command",
    queryLabel = "command search",
    selectedId,
    controller,
    queryController,
    emptyLabel = "no matching commands",
    closeCommandId = "command-palette.close",
    dismissible = true,
    id,
    ...rest
  } = props;
  const listItems: ListProps["items"] = items.map((item) => ({
    id: item.id,
    label: item.label,
    description: item.description,
    disabled: item.disabled,
    selected: item.selected,
    commandId: item.commandId ?? "command-palette.execute",
  }));
  const search = Input({
    id: suffixedId(id, "query"),
    label: queryLabel,
    value: query,
    placeholder,
    controller: queryController,
    style: { layout: { width: { kind: "percent", basisPoints: 10_000 } } },
  });
  const results = List({
    id: suffixedId(id, "results"),
    label: `${label} results`,
    items: listItems,
    selectedId,
    controller,
    emptyLabel,
    style: { layout: { width: { kind: "percent", basisPoints: 10_000 } } },
  });
  const content = Stack({
    direction: "column",
    children: children === undefined ? [search, results] : [search, results, children],
    style: { layout: { overflow: "clip" } },
  });
  return Popover({
    ...rest,
    id,
    label,
    description,
    open,
    dismissible,
    closeCommandId,
    role: "dialog",
    layer: "modal",
    children: content,
  });
};
