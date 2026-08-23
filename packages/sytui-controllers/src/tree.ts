import {
  ControllerBase,
  failure,
  invalidInput,
  success,
  type ControllerDispatch,
  type ControllerInput,
  type ControllerResult,
  type ControllerSnapshot,
} from "./shared.ts";
import {
  createSnapshot,
  describeTreeCause,
  firstChildIndex,
  firstEnabled,
  lastEnabled,
  adjacentEnabled,
  initialSelectedId,
  sameSnapshotContent,
  targetIndex,
  treeCommand,
  updateExpanded,
  validateTreeItems,
  visibleIndex,
  type TreeCommand,
  type TreeMutation,
} from "./tree-model.ts";
export { MAX_TREE_DEPTH } from "./tree-model.ts";

export interface TreeControllerItem {
  readonly id: string;
  readonly label: string;
  readonly children?: readonly TreeControllerItem[];
  readonly expanded?: boolean;
  readonly selected?: boolean;
  readonly disabled?: boolean;
}

export interface TreeVisibleItem {
  readonly id: string;
  readonly label: string;
  readonly depth: number;
  readonly parentId: string | null;
  readonly hasChildren: boolean;
  readonly expanded: boolean;
  readonly selected: boolean;
  readonly disabled: boolean;
}

export interface TreeSnapshot extends ControllerSnapshot {
  readonly kind: "tree";
  readonly items: readonly TreeControllerItem[];
  readonly visibleItems: readonly TreeVisibleItem[];
  readonly activeIndex: number;
  readonly activeId: string | null;
  readonly focusedId: string | null;
  readonly selectedId: string | null;
}

export interface TreeControllerOptions {
  readonly items: readonly TreeControllerItem[];
  readonly activeId?: string;
  readonly selectedId?: string;
}

/** A bounded tree state machine with roving focus and structural navigation. */
export class TreeController extends ControllerBase<TreeSnapshot> {
  constructor(options: TreeControllerOptions) {
    const items = validateTreeItems(options.items);
    const selectedId = initialSelectedId(items, options.selectedId);
    const state = createSnapshot(items, options.activeId, selectedId, 0n);
    super(state);
  }

  setItems(items: readonly TreeControllerItem[]): ControllerResult<TreeSnapshot> {
    const active = this.active("tree.set-items");
    if (!active.ok) return active;
    try {
      const normalized = validateTreeItems(items);
      const selectedId = retainedSelectedId(normalized, this.snapshot.selectedId);
      const next = createSnapshot(
        normalized,
        this.snapshot.activeId ?? undefined,
        selectedId,
        this.nextRevision(),
      );
      if (sameSnapshotContent(this.snapshot, next)) return success(this.snapshot);
      return this.commit(next);
    } catch (cause: unknown) {
      return failure(
        invalidInput("tree.set-items", describeTreeCause(cause), "bounded unique tree items"),
      );
    }
  }

  dispatch(input: ControllerInput): ControllerResult<ControllerDispatch<TreeSnapshot>> {
    const active = this.active("tree.dispatch");
    if (!active.ok) return active;
    const commandResult = treeCommand(input);
    if (!commandResult.ok) return commandResult;
    const command = commandResult.value;
    const targetResult = targetIndex(input, this.snapshot.visibleItems);
    if (!targetResult.ok) return targetResult;
    const targetIndexValue = targetResult.value;
    const mutation = this.mutate(command, targetIndexValue);
    if (!mutation.ok) return mutation;
    if (!mutation.value.changed) {
      return success(
        Object.freeze({
          commandId: command.commandId,
          changed: false,
          activated: mutation.value.activated,
          snapshot: this.snapshot,
        }),
      );
    }
    const next = createSnapshot(
      mutation.value.items,
      mutation.value.activeId ?? undefined,
      mutation.value.selectedId ?? undefined,
      this.nextRevision(),
    );
    const committed = this.commit(next);
    if (!committed.ok) return committed;
    return success(
      Object.freeze({
        commandId: command.commandId,
        changed: true,
        activated: mutation.value.activated,
        snapshot: committed.value,
      }),
    );
  }

  private mutate(
    command: TreeCommand,
    targetIndexValue: number | undefined,
  ): ControllerResult<TreeMutation> {
    const current = this.snapshot;
    const activeIndex = targetIndexValue ?? current.activeIndex;
    if (activeIndex < 0 || activeIndex >= current.visibleItems.length) {
      return failure(invalidInput("tree.dispatch", "empty", "a visible enabled tree item"));
    }
    const target = current.visibleItems[activeIndex];
    if (target === undefined || target.disabled) {
      return failure(
        invalidInput("tree.dispatch", String(activeIndex), "a visible enabled tree item"),
      );
    }
    const activeId = target.id;
    if (command.kind === "activate") {
      return success({
        items: current.items,
        activeId,
        selectedId: activeId,
        changed: current.activeId !== activeId || current.selectedId !== activeId,
        activated: true,
      });
    }
    if (command.kind === "select") {
      return success({
        items: current.items,
        activeId,
        selectedId: activeId,
        changed: current.activeId !== activeId || current.selectedId !== activeId,
        activated: false,
      });
    }
    if (command.kind === "first" || command.kind === "last") {
      const nextIndex =
        command.kind === "first"
          ? firstEnabled(current.visibleItems)
          : lastEnabled(current.visibleItems);
      return this.moveTo(nextIndex);
    }
    if (command.kind === "move") {
      const nextIndex = adjacentEnabled(current.visibleItems, activeIndex, command.delta);
      return this.moveTo(nextIndex);
    }
    if (command.kind === "parent") {
      if (target.hasChildren && target.expanded) {
        return this.setExpanded(target.id, false, activeId);
      }
      const parentIndex =
        target.parentId === null ? -1 : visibleIndex(current.visibleItems, target.parentId);
      return parentIndex < 0 ? this.noop(activeId) : this.moveTo(parentIndex);
    }
    if (command.kind === "child") {
      if (!target.hasChildren) return this.noop(activeId);
      if (!target.expanded) return this.setExpanded(target.id, true, activeId);
      const childIndex = firstChildIndex(current.visibleItems, activeIndex, target.id);
      return childIndex < 0 ? this.noop(activeId) : this.moveTo(childIndex);
    }
    if (command.kind === "toggle") {
      return target.hasChildren
        ? this.setExpanded(target.id, !target.expanded, activeId)
        : this.noop(activeId);
    }
    if (command.kind === "expand") {
      return target.hasChildren && !target.expanded
        ? this.setExpanded(target.id, true, activeId)
        : this.noop(activeId);
    }
    return target.hasChildren && target.expanded
      ? this.setExpanded(target.id, false, activeId)
      : this.noop(activeId);
  }

  private moveTo(index: number): ControllerResult<TreeMutation> {
    if (index < 0 || index >= this.snapshot.visibleItems.length) return this.noop();
    const item = this.snapshot.visibleItems[index];
    if (item === undefined || item.disabled) return this.noop();
    return success({
      items: this.snapshot.items,
      activeId: item.id,
      selectedId: this.snapshot.selectedId,
      changed: this.snapshot.activeId !== item.id,
      activated: false,
    });
  }

  private setExpanded(
    id: string,
    expanded: boolean,
    activeId: string,
  ): ControllerResult<TreeMutation> {
    const updated = updateExpanded(this.snapshot.items, id, expanded);
    if (!updated.changed) return this.noop(activeId);
    return success({
      items: updated.items,
      activeId,
      selectedId: this.snapshot.selectedId,
      changed: true,
      activated: false,
    });
  }

  private noop(activeId: string | null = this.snapshot.activeId): ControllerResult<TreeMutation> {
    return success({
      items: this.snapshot.items,
      activeId,
      selectedId: this.snapshot.selectedId,
      changed: this.snapshot.activeId !== activeId,
      activated: false,
    });
  }
}

function retainedSelectedId(
  items: readonly TreeControllerItem[],
  selectedId: string | null,
): string | undefined {
  if (selectedId !== null && enabledTreeItem(items, selectedId)) return selectedId;
  return initialSelectedId(items, undefined);
}

function enabledTreeItem(items: readonly TreeControllerItem[], id: string): boolean {
  for (const item of items) {
    if (item.id === id) return item.disabled !== true;
    if (item.children !== undefined && enabledTreeItem(item.children, id)) return true;
  }
  return false;
}
