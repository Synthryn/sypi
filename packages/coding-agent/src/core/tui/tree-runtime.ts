import type { FlatNode, TreeRenderItem, TreeSelection } from "./tree-support.ts";

export function branchSegmentStart<Value>(
  direction: "up" | "down",
  flat: readonly FlatNode<Value>[],
  index: number,
): number {
  const selected = flat[index];
  if (selected === undefined) return index;
  const indexById = new Map(flat.map((item, itemIndex) => [item.node.id, itemIndex]));
  const parentById = new Map(flat.map((item) => [item.node.id, item.parentId]));
  const childrenById = new Map<string | undefined, string[]>();
  for (const item of flat) {
    const siblings = childrenById.get(item.parentId) ?? [];
    siblings.push(item.node.id);
    childrenById.set(item.parentId, siblings);
  }
  let currentId = selected.node.id;
  if (direction === "down") {
    while (true) {
      const children = childrenById.get(currentId) ?? [];
      const firstChild = children[0];
      if (firstChild === undefined) return indexById.get(currentId) ?? index;
      if (children.length > 1) return indexById.get(firstChild) ?? index;
      currentId = firstChild;
    }
  }
  while (true) {
    const parentId = parentById.get(currentId);
    if (parentId === undefined) return indexById.get(currentId) ?? index;
    const children = childrenById.get(parentId) ?? [];
    if (children.length > 1) {
      const segmentStart = indexById.get(currentId);
      if (segmentStart !== undefined && segmentStart < index) return segmentStart;
    }
    currentId = parentId;
  }
}

export function treeViewportStart(
  alignment: "center" | "end",
  index: number,
  count: number,
  rows: number,
): number {
  const requested = alignment === "center" ? index - Math.floor(rows / 2) : index - rows + 1;
  return Math.max(0, Math.min(requested, count - rows));
}

export function treeRenderItem<Value>(
  item: FlatNode<Value>,
  index: number,
  selectedIndex: number,
  foldable: boolean,
): TreeRenderItem<Value> {
  return {
    node: item.node,
    value: item.node.value,
    index,
    depth: item.depth,
    parentId: item.parentId,
    hasChildren: item.hasChildren,
    expanded: item.expanded,
    foldable,
    selected: index === selectedIndex,
  };
}

export function treeSelectionFromItem<Value>(item: TreeRenderItem<Value>): TreeSelection<Value> {
  return { node: item.node, value: item.value, index: item.index };
}

export function runTreeCallback(
  callback: () => void | Promise<void> | undefined,
  onError: ((error: unknown) => void) | undefined,
): void {
  try {
    void Promise.resolve(callback()).catch((error: unknown) => onError?.(error));
  } catch (error: unknown) {
    onError?.(error);
  }
}
