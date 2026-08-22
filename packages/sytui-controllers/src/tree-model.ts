import {
  ControllerInputError,
  failure,
  invalidInput,
  isFiniteInteger,
  success,
  type ControllerInput,
  type ControllerResult,
  MAX_CONTROLLER_ITEMS,
  MAX_TEXT_LENGTH,
} from "./shared.ts";
import type { TreeControllerItem, TreeSnapshot, TreeVisibleItem } from "./tree.ts";

export const MAX_TREE_DEPTH = 64;

export type TreeCommand =
  | Readonly<{ readonly kind: "move"; readonly delta: -1 | 1; readonly commandId: string }>
  | Readonly<{ readonly kind: "first" | "last"; readonly commandId: string }>
  | Readonly<{ readonly kind: "parent" | "child"; readonly commandId: string }>
  | Readonly<{
      readonly kind: "toggle" | "expand" | "collapse";
      readonly commandId: string;
    }>
  | Readonly<{ readonly kind: "select"; readonly commandId: string }>
  | Readonly<{ readonly kind: "activate"; readonly commandId: string }>;

export interface TreeMutation {
  readonly items: readonly TreeControllerItem[];
  readonly activeId: string | null;
  readonly selectedId: string | null;
  readonly changed: boolean;
  readonly activated: boolean;
}
export function treeCommand(input: ControllerInput): ControllerResult<TreeCommand> {
  if (input.kind === "command") return treeCommandInput(input.commandId, input.amount);
  if (input.kind === "keyboard") return treeKeyboardCommand(input.key);
  return treePointerCommand(input.gesture, input.delta);
}

export function treeCommandInput(
  commandId: string,
  amount: number | undefined,
): ControllerResult<TreeCommand> {
  switch (commandId) {
    case "tree.previous":
      return success({ kind: "move", delta: -1, commandId });
    case "tree.next":
      return success({ kind: "move", delta: 1, commandId });
    case "tree.first":
      return success({ kind: "first", commandId });
    case "tree.last":
      return success({ kind: "last", commandId });
    case "tree.parent":
      return success({ kind: "parent", commandId });
    case "tree.child":
      return success({ kind: "child", commandId });
    case "tree.toggle":
      return success({ kind: "toggle", commandId });
    case "tree.expand":
      return success({ kind: "expand", commandId });
    case "tree.collapse":
      return success({ kind: "collapse", commandId });
    case "tree.select":
      return success({ kind: "select", commandId });
    case "tree.activate":
      return success({ kind: "activate", commandId });
    case "tree.scroll": {
      const scrollAmount = amount ?? 0;
      if (!isFiniteInteger(scrollAmount) || scrollAmount === 0) {
        return failure(
          invalidInput("tree.command", String(scrollAmount), "a non-zero integer amount"),
        );
      }
      return success({ kind: "move", delta: scrollAmount > 0 ? 1 : -1, commandId });
    }
    default:
      return failure(invalidInput("tree.command", commandId, "a tree command"));
  }
}

function treeKeyboardCommand(key: string): ControllerResult<TreeCommand> {
  switch (key) {
    case "ArrowUp":
    case "k":
      return success({ kind: "move", delta: -1, commandId: "tree.previous" });
    case "ArrowDown":
    case "j":
      return success({ kind: "move", delta: 1, commandId: "tree.next" });
    case "ArrowLeft":
      return success({ kind: "parent", commandId: "tree.parent" });
    case "ArrowRight":
      return success({ kind: "child", commandId: "tree.child" });
    case "Home":
      return success({ kind: "first", commandId: "tree.first" });
    case "End":
      return success({ kind: "last", commandId: "tree.last" });
    case "Enter":
    case " ":
      return success({ kind: "activate", commandId: "tree.activate" });
    default:
      return failure(invalidInput("tree.keyboard", key, "a supported tree key"));
  }
}

function treePointerCommand(
  gesture: Extract<ControllerInput, { readonly kind: "pointer" }>["gesture"],
  delta: number | undefined,
): ControllerResult<TreeCommand> {
  if (gesture === "activate") return success({ kind: "select", commandId: "tree.select" });
  if (gesture === "context") return success({ kind: "toggle", commandId: "tree.toggle" });
  if (gesture === "scroll") {
    const scrollDelta = delta ?? 0;
    if (!isFiniteInteger(scrollDelta) || scrollDelta === 0) {
      return failure(invalidInput("tree.pointer", String(scrollDelta), "a non-zero integer delta"));
    }
    return success({
      kind: "move",
      delta: scrollDelta > 0 ? 1 : -1,
      commandId: "tree.scroll",
    });
  }
  return failure(invalidInput("tree.pointer", gesture, "activate, context, or scroll"));
}

export function targetIndex(
  input: ControllerInput,
  visible: readonly TreeVisibleItem[],
): ControllerResult<number | undefined> {
  const index = input.kind === "command" || input.kind === "pointer" ? input.index : undefined;
  if (index === undefined) return success(undefined);
  if (!isFiniteInteger(index) || index < 0 || index >= visible.length) {
    return failure(invalidInput("tree.target", String(index), "an existing visible tree index"));
  }
  if (visible[index]?.disabled) {
    return failure(invalidInput("tree.target", String(index), "an enabled visible tree index"));
  }
  return success(index);
}

export function createSnapshot(
  items: readonly TreeControllerItem[],
  requestedActiveId: string | undefined,
  selectedId: string | undefined,
  revision: bigint,
): TreeSnapshot {
  const visibleItems = flattenTree(items, selectedId ?? null);
  const activeIndex = activeIndexFor(visibleItems, requestedActiveId, selectedId);
  const activeId = visibleItems[activeIndex]?.id ?? null;
  return Object.freeze({
    kind: "tree" as const,
    revision,
    status: "active" as const,
    items,
    visibleItems,
    activeIndex,
    activeId,
    focusedId: activeId,
    selectedId: selectedId ?? null,
  });
}

function flattenTree(
  items: readonly TreeControllerItem[],
  selectedId: string | null,
): readonly TreeVisibleItem[] {
  const visible: TreeVisibleItem[] = [];
  const visit = (item: TreeControllerItem, depth: number, parentId: string | null): void => {
    if (visible.length >= MAX_CONTROLLER_ITEMS || depth > MAX_TREE_DEPTH) return;
    const children = item.children;
    const hasChildren = children !== undefined && children.length > 0;
    const expanded = hasChildren && item.expanded === true;
    visible.push(
      Object.freeze({
        id: item.id,
        label: item.label,
        depth,
        parentId,
        hasChildren,
        expanded,
        selected: item.disabled !== true && selectedId === item.id,
        disabled: item.disabled === true,
      }),
    );
    if (!expanded || children === undefined) return;
    for (const child of children) {
      visit(child, depth + 1, item.id);
      if (visible.length >= MAX_CONTROLLER_ITEMS) return;
    }
  };
  for (const item of items) {
    visit(item, 0, null);
    if (visible.length >= MAX_CONTROLLER_ITEMS) break;
  }
  return Object.freeze(visible);
}

function activeIndexFor(
  visible: readonly TreeVisibleItem[],
  requestedActiveId: string | undefined,
  selectedId: string | undefined,
): number {
  const requested = requestedActiveId === undefined ? -1 : enabledIndex(visible, requestedActiveId);
  if (requested >= 0) return requested;
  const selected = selectedId === undefined ? -1 : enabledIndex(visible, selectedId);
  if (selected >= 0) return selected;
  return firstEnabled(visible);
}

function enabledIndex(visible: readonly TreeVisibleItem[], id: string): number {
  const index = visible.findIndex((item) => item.id === id);
  if (index < 0) return -1;
  const item = visible[index];
  return item === undefined || item.disabled ? -1 : index;
}

export function firstEnabled(visible: readonly TreeVisibleItem[]): number {
  return visible.findIndex((item) => !item.disabled);
}

export function lastEnabled(visible: readonly TreeVisibleItem[]): number {
  for (let index = visible.length - 1; index >= 0; index -= 1) {
    const item = visible[index];
    if (item !== undefined && !item.disabled) return index;
  }
  return -1;
}

export function adjacentEnabled(
  visible: readonly TreeVisibleItem[],
  currentIndex: number,
  delta: -1 | 1,
): number {
  let index = currentIndex + delta;
  while (index >= 0 && index < visible.length) {
    const item = visible[index];
    if (item !== undefined && !item.disabled) return index;
    index += delta;
  }
  return currentIndex;
}

export function firstChildIndex(
  visible: readonly TreeVisibleItem[],
  activeIndex: number,
  parentId: string,
): number {
  const activeDepth = visible[activeIndex]?.depth ?? 0;
  for (let index = activeIndex + 1; index < visible.length; index += 1) {
    const candidate = visible[index];
    if (candidate === undefined || candidate.depth <= activeDepth) break;
    if (candidate.depth === activeDepth + 1 && candidate.parentId === parentId) {
      if (!candidate.disabled) return index;
    }
  }
  return -1;
}

export function visibleIndex(visible: readonly TreeVisibleItem[], id: string): number {
  const index = visible.findIndex((item) => item.id === id);
  if (index < 0) return -1;
  const item = visible[index];
  return item === undefined || item.disabled ? -1 : index;
}

export function updateExpanded(
  items: readonly TreeControllerItem[],
  id: string,
  expanded: boolean,
): Readonly<{ readonly items: readonly TreeControllerItem[]; readonly changed: boolean }> {
  let changed = false;
  const nextItems: TreeControllerItem[] = [];
  for (const item of items) {
    let nextItem = item;
    const children = item.children;
    if (
      item.id === id &&
      children !== undefined &&
      children.length > 0 &&
      item.expanded !== expanded
    ) {
      nextItem = Object.freeze({ ...item, expanded });
      changed = true;
    } else if (children !== undefined) {
      const childUpdate = updateExpanded(children, id, expanded);
      if (childUpdate.changed) {
        nextItem = Object.freeze({ ...item, children: childUpdate.items });
        changed = true;
      }
    }
    nextItems.push(nextItem);
  }
  return changed ? { items: Object.freeze(nextItems), changed: true } : { items, changed: false };
}

export function validateTreeItems(
  items: readonly TreeControllerItem[],
): readonly TreeControllerItem[] {
  if (items.length > MAX_CONTROLLER_ITEMS) {
    throw new ControllerInputError(`at most ${MAX_CONTROLLER_ITEMS} tree items are supported`);
  }
  const ids = new Set<string>();
  let count = 0;
  const normalize = (
    source: readonly TreeControllerItem[],
    depth: number,
    ancestors: ReadonlySet<TreeControllerItem>,
  ): readonly TreeControllerItem[] => {
    if (depth > MAX_TREE_DEPTH)
      throw new ControllerInputError("tree depth exceeds the safety bound");
    const normalized: TreeControllerItem[] = [];
    for (const item of source) {
      if (ancestors.has(item)) throw new ControllerInputError("tree contains a cycle");
      if (typeof item.id !== "string" || item.id.length === 0 || item.id.length > 256) {
        throw new ControllerInputError("tree item IDs must be non-empty and bounded");
      }
      if (typeof item.label !== "string" || item.label.length > MAX_TEXT_LENGTH) {
        throw new ControllerInputError("tree item labels must be bounded");
      }
      if (ids.has(item.id)) throw new ControllerInputError(`duplicate tree item ${item.id}`);
      ids.add(item.id);
      count += 1;
      if (count > MAX_CONTROLLER_ITEMS) {
        throw new ControllerInputError(`at most ${MAX_CONTROLLER_ITEMS} tree items are supported`);
      }
      const children = item.children;
      const nextAncestors = new Set<TreeControllerItem>(ancestors);
      nextAncestors.add(item);
      const normalizedChildren =
        children === undefined || children.length === 0
          ? undefined
          : normalize(children, depth + 1, nextAncestors);
      normalized.push(
        Object.freeze({
          id: item.id,
          label: item.label,
          ...(normalizedChildren === undefined ? {} : { children: normalizedChildren }),
          ...(normalizedChildren === undefined || normalizedChildren.length === 0
            ? {}
            : { expanded: item.expanded === true }),
          ...(item.selected === true ? { selected: true } : {}),
          ...(item.disabled === true ? { disabled: true } : {}),
        }),
      );
    }
    return Object.freeze(normalized);
  };
  return normalize(items, 0, new Set<TreeControllerItem>());
}

export function initialSelectedId(
  items: readonly TreeControllerItem[],
  requested: string | undefined,
): string | undefined {
  if (requested !== undefined) {
    const found = findTreeItem(items, requested);
    if (found === undefined || found.disabled === true) {
      throw new ControllerInputError("selectedId must identify an enabled tree item");
    }
    return requested;
  }
  return findSelectedTreeItem(items)?.id;
}

function findTreeItem(
  items: readonly TreeControllerItem[],
  id: string,
): TreeControllerItem | undefined {
  for (const item of items) {
    if (item.id === id) return item;
    const found = item.children === undefined ? undefined : findTreeItem(item.children, id);
    if (found !== undefined) return found;
  }
  return undefined;
}

function findSelectedTreeItem(
  items: readonly TreeControllerItem[],
): TreeControllerItem | undefined {
  for (const item of items) {
    if (item.selected === true && item.disabled !== true) return item;
    const found = item.children === undefined ? undefined : findSelectedTreeItem(item.children);
    if (found !== undefined) return found;
  }
  return undefined;
}

export function sameSnapshotContent(left: TreeSnapshot, right: TreeSnapshot): boolean {
  if (
    left.activeId !== right.activeId ||
    left.selectedId !== right.selectedId ||
    left.visibleItems.length !== right.visibleItems.length
  ) {
    return false;
  }
  for (let index = 0; index < left.visibleItems.length; index += 1) {
    const before = left.visibleItems[index];
    const after = right.visibleItems[index];
    if (
      before?.id !== after?.id ||
      before?.label !== after?.label ||
      before?.depth !== after?.depth ||
      before?.parentId !== after?.parentId ||
      before?.hasChildren !== after?.hasChildren ||
      before?.expanded !== after?.expanded ||
      before?.selected !== after?.selected ||
      before?.disabled !== after?.disabled
    ) {
      return false;
    }
  }
  return sameTreeContent(left.items, right.items);
}

function sameTreeContent(
  left: readonly TreeControllerItem[],
  right: readonly TreeControllerItem[],
): boolean {
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    const leftItem = left[index];
    const rightItem = right[index];
    if (
      leftItem?.id !== rightItem?.id ||
      leftItem?.label !== rightItem?.label ||
      leftItem?.expanded !== rightItem?.expanded ||
      leftItem?.selected !== rightItem?.selected ||
      leftItem?.disabled !== rightItem?.disabled
    ) {
      return false;
    }
    const leftChildren = leftItem?.children;
    const rightChildren = rightItem?.children;
    if (leftChildren === undefined || rightChildren === undefined) {
      if (leftChildren !== rightChildren) return false;
    } else if (!sameTreeContent(leftChildren, rightChildren)) {
      return false;
    }
  }
  return true;
}

export function describeTreeCause(cause: unknown): string {
  return cause instanceof Error ? `${cause.name}:${cause.message.length}` : typeof cause;
}
