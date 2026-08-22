import {
  View as NativeView,
  type UICommonProps,
  type UIElement,
  type UIKey,
  type UISemantics,
} from "@sytui/jsx";
import { createActionBinding } from "../actions.ts";
import { mergeInteraction, mergeLayout } from "../component-helpers.ts";
import { cleanProps, sameKey } from "../component-utils.ts";
import { Text } from "../controls.ts";

const MAX_TREE_ITEMS = 2_048;
const MAX_TREE_DEPTH = 64;

export interface TreeItem {
  readonly id: UIKey;
  readonly label: string;
  readonly description?: string;
  readonly children?: readonly TreeItem[];
  readonly expanded?: boolean;
  readonly selected?: boolean;
  readonly disabled?: boolean;
  readonly commandId?: string;
  readonly toggleCommandId?: string;
}

export interface TreeProps extends UICommonProps {
  readonly items: readonly TreeItem[];
  readonly label?: string;
  readonly selectedId?: UIKey;
  readonly emptyLabel?: string;
  readonly selectCommandId?: string;
  readonly toggleCommandId?: string;
  readonly maxVisibleItems?: number;
}

/** A controlled, flattened tree projection with explicit expand/select routes. */
export const Tree = (props: TreeProps): UIElement => {
  const {
    children,
    items,
    label = "tree",
    selectedId,
    emptyLabel = "no items",
    selectCommandId = "tree.select",
    toggleCommandId = "tree.toggle",
    maxVisibleItems = MAX_TREE_ITEMS,
    ...rest
  } = props;
  const visible = flattenTree(items, selectedId, boundedCount(maxVisibleItems));
  const rows =
    visible.length === 0
      ? [Text({ text: emptyLabel, tone: "muted" })]
      : visible.map((entry) => treeItem(entry, selectCommandId, toggleCommandId));
  return NativeView(
    cleanProps({
      ...rest,
      children: children === undefined ? rows : [...rows, children],
      label,
      style: mergeLayout(rest.style, { direction: "column", overflow: "scroll" }),
      semantics: treeSemantics(rest.semantics, label, visible.length),
    }),
  );
};

interface VisibleTreeItem {
  readonly item: TreeItem;
  readonly depth: number;
  readonly selected: boolean;
  readonly hasChildren: boolean;
  readonly expanded: boolean;
}

function flattenTree(
  items: readonly TreeItem[],
  selectedId: UIKey | undefined,
  maximum: number,
): readonly VisibleTreeItem[] {
  const visible: VisibleTreeItem[] = [];
  const visit = (item: TreeItem, depth: number, ancestors: ReadonlySet<TreeItem>): void => {
    if (visible.length >= maximum || depth > MAX_TREE_DEPTH || ancestors.has(item)) return;
    const hasChildren = item.children !== undefined && item.children.length > 0;
    const expanded = hasChildren && item.expanded === true;
    const selected =
      item.disabled !== true &&
      (selectedId === undefined ? item.selected === true : sameKey(item.id, selectedId));
    visible.push({ item, depth, selected, hasChildren, expanded });
    if (!expanded || item.children === undefined) return;
    const nextAncestors = new Set<TreeItem>(ancestors);
    nextAncestors.add(item);
    for (const child of item.children) {
      visit(child, depth + 1, nextAncestors);
      if (visible.length >= maximum) return;
    }
  };
  for (const item of items) {
    visit(item, 0, new Set<TreeItem>());
    if (visible.length >= maximum) break;
  }
  return visible;
}

function treeItem(
  entry: VisibleTreeItem,
  selectCommandId: string,
  defaultToggleCommandId: string,
): UIElement {
  const { item, depth, selected, hasChildren, expanded } = entry;
  const disabled = item.disabled === true;
  const marker = hasChildren ? (expanded ? "v" : ">") : " ";
  const prefix = `${"  ".repeat(Math.min(depth, MAX_TREE_DEPTH))}${marker} `;
  const bindings = [
    createActionBinding({
      actionId: item.id,
      commandId: item.commandId ?? selectCommandId,
      title: `select ${item.label}`,
      disabled,
      keyboardRoutes: [{ keys: ["Enter"] }, { keys: [" "] }],
      pointerRoutes: [{ gesture: "activate", button: "primary" }],
    }),
    ...(hasChildren
      ? [
          createActionBinding({
            actionId: item.id,
            commandId: item.toggleCommandId ?? defaultToggleCommandId,
            title: `${expanded ? "collapse" : "expand"} ${item.label}`,
            disabled,
            keyboardRoutes: [{ keys: ["ArrowLeft"] }, { keys: ["ArrowRight"] }],
            pointerRoutes: [{ gesture: "context", button: "secondary" }],
          }),
        ]
      : []),
  ];
  return NativeView(
    cleanProps({
      id: item.id,
      label: item.label,
      children: [
        Text({ text: `${prefix}${item.label}` }),
        ...(item.description === undefined
          ? []
          : [Text({ text: item.description, tone: "muted" })]),
      ],
      style: mergeInteraction(mergeLayout(undefined, { direction: "column", overflow: "clip" }), {
        disabled,
        focusable: true,
      }),
      semantics: {
        role: "treeitem",
        name: item.label,
        ...(item.description === undefined ? {} : { description: item.description }),
        value: `depth ${String(depth)}`,
        state: { disabled, selected, expanded: hasChildren ? expanded : null },
      },
      bindings,
    }),
  );
}

function treeSemantics(
  source: UISemantics | undefined,
  label: string,
  visibleCount: number,
): UISemantics {
  return {
    ...source,
    role: "tree",
    name: source?.name ?? label,
    value: source?.value ?? `${String(visibleCount)} visible items`,
  };
}

function boundedCount(value: number): number {
  return Number.isSafeInteger(value) ? Math.min(MAX_TREE_ITEMS, Math.max(1, value)) : 1;
}
