import {
  type CancelClaim,
  type Component,
  type PointerIntent,
  type RenderContext,
  type TuiInputEvent,
  type TuiInputLayer,
  sliceByColumn,
  visibleWidth,
} from "@synthryn/sypi-tui";
import { fitLine } from "./layout.ts";
import { clampLines } from "./width.ts";

export interface TreeNode<Value> {
  readonly id: string;
  readonly label: string;
  readonly value?: Value;
  readonly description?: string;
  readonly children?: readonly TreeNode<Value>[];
  readonly parentId?: string | null;
  readonly expanded?: boolean;
  readonly disabled?: boolean;
}

export interface TreeSelection<Value> {
  readonly node: TreeNode<Value>;
  readonly value: Value | undefined;
  readonly index: number;
}

export interface TreeRenderItem<Value> extends TreeSelection<Value> {
  readonly depth: number;
  readonly parentId: string | undefined;
  readonly hasChildren: boolean;
  readonly expanded: boolean;
  readonly foldable: boolean;
  readonly selected: boolean;
}

export interface TreeRenderedRow {
  readonly fixed?: string;
  readonly body: string;
  readonly anchorColumn?: number;
}

export interface TreeViewportRenderState<Value> {
  readonly items: readonly TreeRenderItem<Value>[];
  readonly selectedIndex: number;
  readonly startIndex: number;
  readonly endIndex: number;
  readonly viewportRows: number;
  readonly collapsedIds: ReadonlySet<string>;
  readonly isFoldable: (id: string) => boolean;
}

export interface TreeTheme {
  readonly selected?: (text: string) => string;
  readonly disabled?: (text: string) => string;
  readonly description?: (text: string) => string;
  readonly empty?: (text: string) => string;
}

export interface TreeOptions<Value> {
  readonly nodes: readonly TreeNode<Value>[];
  readonly hierarchy?: "nested" | "parent";
  readonly initialIndex?: number;
  readonly initialId?: string;
  readonly expandedIds?: readonly string[];
  readonly defaultExpanded?: boolean;
  readonly pageRows?: number;
  readonly viewportAlignment?: "center" | "end";
  readonly wrapNavigation?: boolean;
  readonly horizontalViewport?: boolean;
  readonly emptyState?: string;
  readonly theme?: TreeTheme;
  readonly renderRow?: (item: TreeRenderItem<Value>) => TreeRenderedRow;
  readonly renderViewport?: (
    state: TreeViewportRenderState<Value>,
    width: number,
  ) => readonly string[];
  readonly pointerRegionId?: (selection: TreeSelection<Value>) => string;
  readonly onSelect?: (selection: TreeSelection<Value>) => void | Promise<void>;
  readonly onSelectionChange?: (selection: TreeSelection<Value>) => void;
  readonly onCopy?: (selection: TreeSelection<Value>) => void | Promise<void>;
  readonly onEdit?: (selection: TreeSelection<Value>) => void | Promise<void>;
  readonly onDismiss?: () => void;
  readonly onCancel?: () => void;
  readonly onError?: (error: unknown) => void;
}

export interface TreeSetNodesOptions {
  readonly selectedId?: string;
}

interface FlatNode<Value> {
  readonly node: TreeNode<Value>;
  readonly depth: number;
  readonly parentId: string | undefined;
  readonly hasChildren: boolean;
  readonly expanded: boolean;
}

interface TreeHierarchy<Value> {
  readonly roots: readonly TreeNode<Value>[];
  readonly nodesById: ReadonlyMap<string, TreeNode<Value>>;
  readonly parentById: ReadonlyMap<string, string | undefined>;
  readonly childrenById: ReadonlyMap<string, readonly TreeNode<Value>[]>;
}

interface RenderedTreeRow {
  readonly fixed: string;
  readonly body: string;
  readonly anchorColumn: number;
  readonly selected: boolean;
}

const MIN_VISIBLE_ANCHOR_CONTENT_WIDTH = 4;
const MAX_VISIBLE_ANCHOR_CONTENT_WIDTH = 20;
const MIN_ANCHOR_CONTEXT_WIDTH = 2;
const MAX_ANCHOR_CONTEXT_WIDTH = 12;

function widthOf(value: number): number {
  return Number.isFinite(value) ? Math.max(1, Math.floor(value)) : 1;
}

function rowsOf(value: number): number {
  return Number.isFinite(value) ? Math.max(1, Math.floor(value)) : 1;
}

/** A keyboard and pointer navigable hierarchical list with replaceable domain rendering. */
export class Tree<Value> implements Component {
  private nodes: readonly TreeNode<Value>[];
  private readonly hierarchyMode: "nested" | "parent";
  private readonly defaultExpanded: boolean;
  private readonly pageRows: number | undefined;
  private readonly viewportAlignment: "center" | "end";
  private readonly wrapNavigation: boolean;
  private readonly horizontalViewport: boolean;
  private readonly emptyState: string;
  private readonly theme: TreeTheme;
  private readonly renderRow: ((item: TreeRenderItem<Value>) => TreeRenderedRow) | undefined;
  private readonly renderViewportRows:
    | ((state: TreeViewportRenderState<Value>, width: number) => readonly string[])
    | undefined;
  private readonly pointerRegionId: ((selection: TreeSelection<Value>) => string) | undefined;
  private readonly onSelect:
    | ((selection: TreeSelection<Value>) => void | Promise<void>)
    | undefined;
  private readonly onSelectionChange: ((selection: TreeSelection<Value>) => void) | undefined;
  private readonly onCopy: ((selection: TreeSelection<Value>) => void | Promise<void>) | undefined;
  private readonly onEdit: ((selection: TreeSelection<Value>) => void | Promise<void>) | undefined;
  private readonly onDismiss: (() => void) | undefined;
  private readonly onCancel: (() => void) | undefined;
  private readonly onError: ((error: unknown) => void) | undefined;
  private readonly expandedIds: Set<string>;
  private readonly collapsedIds = new Set<string>();
  private readonly claim: CancelClaim;
  private readonly layer: TuiInputLayer;
  private index: number;
  private disposed = false;

  constructor(options: TreeOptions<Value>) {
    this.nodes = [...options.nodes];
    this.hierarchyMode = options.hierarchy ?? "nested";
    this.defaultExpanded = options.defaultExpanded ?? false;
    this.pageRows = options.pageRows;
    this.viewportAlignment = options.viewportAlignment ?? "end";
    this.wrapNavigation = options.wrapNavigation ?? false;
    this.horizontalViewport = options.horizontalViewport ?? false;
    this.emptyState = options.emptyState ?? "no items available";
    this.theme = options.theme ?? {};
    this.renderRow = options.renderRow;
    this.renderViewportRows = options.renderViewport;
    this.pointerRegionId = options.pointerRegionId;
    this.onSelect = options.onSelect;
    this.onSelectionChange = options.onSelectionChange;
    this.onCopy = options.onCopy;
    this.onEdit = options.onEdit;
    this.onDismiss = options.onDismiss;
    this.onCancel = options.onCancel;
    this.onError = options.onError;
    this.expandedIds = new Set(options.expandedIds ?? []);
    this.seedExpanded(this.nodes);
    const initialIndex =
      options.initialId === undefined ? undefined : this.findVisibleIndex(options.initialId);
    this.index = this.normalizeIndex(initialIndex ?? options.initialIndex ?? 0);
    this.claim = {
      rung: "focused-layer",
      isActive: (): boolean => !this.disposed && this.onCancel !== undefined,
      settle: (): void => this.onCancel?.(),
    };
    this.layer = {
      pointerPolicy: "full",
      handleInput: (event): void => this.handleEvent(event),
    };
  }

  get activeIndex(): number {
    return this.index;
  }

  get cancelClaim(): CancelClaim {
    return this.claim;
  }

  get inputLayer(): TuiInputLayer {
    return this.layer;
  }

  get pointerPolicy(): "full" {
    return "full";
  }

  getSelection(): TreeSelection<Value> | undefined {
    const flat = this.flatten()[this.index];
    return flat === undefined
      ? undefined
      : { node: flat.node, value: flat.node.value, index: this.index };
  }

  getCollapsedIds(): ReadonlySet<string> {
    return this.collapsedIds;
  }

  setNodes(nodes: readonly TreeNode<Value>[], options: TreeSetNodesOptions = {}): void {
    const selectedId = options.selectedId ?? this.getSelection()?.node.id;
    this.nodes = [...nodes];
    this.seedExpanded(this.nodes);
    const selectedIndex = selectedId === undefined ? undefined : this.findVisibleIndex(selectedId);
    this.index = this.normalizeIndex(selectedIndex ?? this.index);
  }

  setSelectedIndex(index: number): void {
    this.setIndex(index, true);
  }

  setSelectedId(id: string): boolean {
    const index = this.findVisibleIndex(id);
    if (index === undefined) return false;
    this.setIndex(index, true);
    return true;
  }

  resetExpanded(): void {
    const selectedId = this.getSelection()?.node.id;
    this.expandedIds.clear();
    this.collapsedIds.clear();
    this.seedExpanded(this.nodes);
    this.restoreSelection(selectedId);
  }

  toggleExpanded(id = this.flatten()[this.index]?.node.id): boolean {
    if (id === undefined) return false;
    const hierarchy = this.buildHierarchy();
    if ((hierarchy.childrenById.get(id)?.length ?? 0) === 0) return false;
    const selectedId = this.getSelection()?.node.id;
    if (this.isExpanded(id)) {
      if (this.defaultExpanded) this.collapsedIds.add(id);
      else this.expandedIds.delete(id);
    } else if (this.defaultExpanded) {
      this.collapsedIds.delete(id);
    } else {
      this.expandedIds.add(id);
    }
    this.restoreSelection(selectedId);
    return true;
  }

  moveSelection(delta: number, wrap = this.wrapNavigation): void {
    const count = this.flatten().length;
    if (count === 0) return;
    const next = this.index + Math.trunc(delta);
    this.setIndex(wrap ? (next + count) % count : next, true);
  }

  movePage(direction: -1 | 1): void {
    const rows = this.pageRows ?? 5;
    this.moveSelection(direction * rows, false);
  }

  foldOrMoveBranch(direction: "up" | "down"): void {
    const flat = this.flatten();
    const current = flat[this.index];
    if (current === undefined) return;
    const foldable = this.isBranchFoldable(current.node.id);
    if (direction === "up" && foldable && current.expanded) {
      this.toggleExpanded(current.node.id);
      return;
    }
    if (direction === "down" && foldable && !current.expanded) {
      this.toggleExpanded(current.node.id);
      return;
    }
    const target = this.findBranchSegmentStart(direction, flat);
    this.setIndex(target, true);
  }

  selectSelected(): void {
    const selection = this.getSelection();
    if (selection !== undefined && !selection.node.disabled) {
      this.runCallback(() => this.onSelect?.(selection));
    }
  }

  copySelected(): void {
    const selection = this.getSelection();
    if (selection !== undefined) this.runCallback(() => this.onCopy?.(selection));
  }

  editSelected(): void {
    const selection = this.getSelection();
    if (selection !== undefined && !selection.node.disabled) {
      this.runCallback(() => this.onEdit?.(selection));
    }
  }

  cancel(): void {
    this.onCancel?.();
  }

  handleInput(data: string): void {
    const current = this.flatten()[this.index];
    if (data === "\x1b[A") this.moveSelection(-1);
    else if (data === "\x1b[B") this.moveSelection(1);
    else if (data === "\x1b[5~") this.movePage(-1);
    else if (data === "\x1b[6~") this.movePage(1);
    else if (data === "\x1b[H") this.setIndex(0, true);
    else if (data === "\x1b[F") this.setIndex(this.flatten().length - 1, true);
    else if (data === "\x1b[C") this.expandOrDescend(current);
    else if (data === "\x1b[D") this.collapseOrAscend(current);
    else if (data === " ") this.toggleExpanded(current?.node.id);
    else if (data === "\r" || data === "\n") this.selectSelected();
    else if (data === "\x1b" || data === "q") this.onCancel?.();
  }

  render(width: number, context?: RenderContext): string[] {
    return this.renderRows(widthOf(width), undefined, context);
  }

  renderViewport(width: number, rows: number, context?: RenderContext): string[] {
    return this.renderRows(widthOf(width), rowsOf(rows), context);
  }

  invalidate(): void {}

  dispose(): void {
    this.disposed = true;
  }

  private renderRows(width: number, rows: number | undefined, context?: RenderContext): string[] {
    const flat = this.flatten();
    const viewportRows = Math.min(rows ?? this.pageRows ?? flat.length, Math.max(1, flat.length));
    if (flat.length === 0) {
      if (this.renderViewportRows !== undefined) {
        const lines = this.renderViewportRows(
          {
            items: [],
            selectedIndex: 0,
            startIndex: 0,
            endIndex: 0,
            viewportRows: rows ?? this.pageRows ?? 1,
            collapsedIds: this.collapsedIds,
            isFoldable: (id): boolean => this.isBranchFoldable(id),
          },
          width,
        );
        return this.clampRenderedLines(lines, width, rows);
      }
      const empty = this.theme.empty?.(this.emptyState) ?? this.emptyState;
      return clampLines([fitLine(empty, width)], width);
    }

    const startIndex = this.viewportStart(flat.length, viewportRows);
    const endIndex = Math.min(flat.length, startIndex + viewportRows);
    const items = flat.map((item, index) => this.toRenderItem(item, index));
    let lines: readonly string[];
    if (this.renderViewportRows !== undefined) {
      lines = this.renderViewportRows(
        {
          items,
          selectedIndex: this.index,
          startIndex,
          endIndex,
          viewportRows,
          collapsedIds: this.collapsedIds,
          isFoldable: (id): boolean => this.isBranchFoldable(id),
        },
        width,
      );
    } else {
      lines = this.renderDefaultRows(items.slice(startIndex, endIndex), width, rows === undefined);
    }
    this.publishRows(items, startIndex, endIndex, width, context);
    return this.clampRenderedLines(lines, width, rows);
  }

  private clampRenderedLines(
    lines: readonly string[],
    width: number,
    rows: number | undefined,
  ): string[] {
    const clamped = clampLines([...lines], width);
    return rows === undefined ? clamped : clamped.slice(0, rows);
  }

  private renderDefaultRows(
    items: readonly TreeRenderItem<Value>[],
    width: number,
    includeDescriptions: boolean,
  ): string[] {
    const rendered = items.map((item) => {
      if (this.renderRow !== undefined) {
        const row = this.renderRow(item);
        return {
          fixed: row.fixed ?? "",
          body: row.body,
          anchorColumn: row.anchorColumn ?? 0,
          selected: item.selected,
        };
      }
      const prefix = `${"  ".repeat(item.depth)}${item.hasChildren ? (item.expanded ? "[-] " : "[+] ") : "    "}`;
      const body = `${prefix}${item.node.label}`;
      const text = item.node.disabled
        ? (this.theme.disabled?.(body) ?? body)
        : item.selected
          ? (this.theme.selected?.(body) ?? body)
          : body;
      return { fixed: "", body: text, anchorColumn: visibleWidth(prefix), selected: item.selected };
    });
    const lines = this.renderHorizontalRows(rendered, width);
    if (!includeDescriptions || this.renderRow !== undefined) return lines;

    const withDescriptions: string[] = [];
    for (let index = 0; index < items.length; index += 1) {
      const item = items[index];
      const line = lines[index];
      if (item === undefined || line === undefined) continue;
      withDescriptions.push(line);
      if (item.node.description !== undefined) {
        const description = `    ${item.node.description}`;
        withDescriptions.push(fitLine(this.theme.description?.(description) ?? description, width));
      }
    }
    return withDescriptions;
  }

  private renderHorizontalRows(rows: readonly RenderedTreeRow[], width: number): string[] {
    if (!this.horizontalViewport) {
      return rows.map((row) => fitLine(`${row.fixed}${row.body}`, width));
    }
    const fixedWidth = rows.reduce((max, row) => Math.max(max, visibleWidth(row.fixed)), 0);
    const viewportWidth = Math.max(0, width - fixedWidth);
    const maxBodyWidth = rows.reduce((max, row) => Math.max(max, visibleWidth(row.body)), 0);
    const maxHorizontalScroll = Math.max(0, maxBodyWidth - viewportWidth);
    const selected = rows.find((row) => row.selected);
    let horizontalScroll = 0;
    if (selected !== undefined && maxHorizontalScroll > 0) {
      const visibleAnchorWidth = Math.min(
        MAX_VISIBLE_ANCHOR_CONTENT_WIDTH,
        Math.max(MIN_VISIBLE_ANCHOR_CONTENT_WIDTH, Math.floor(viewportWidth / 3)),
      );
      if (selected.anchorColumn > viewportWidth - visibleAnchorWidth) {
        const contextWidth = Math.min(
          MAX_ANCHOR_CONTEXT_WIDTH,
          Math.max(MIN_ANCHOR_CONTEXT_WIDTH, Math.floor(viewportWidth / 4)),
        );
        horizontalScroll = Math.min(maxHorizontalScroll, selected.anchorColumn - contextWidth);
      }
    }
    return rows.map((row) => {
      const fixedPadding = " ".repeat(Math.max(0, fixedWidth - visibleWidth(row.fixed)));
      const body =
        horizontalScroll === 0
          ? row.body
          : `${sliceByColumn(row.body, horizontalScroll, viewportWidth, true)}\x1b[0m`;
      return fitLine(`${row.fixed}${fixedPadding}${body}`, width);
    });
  }

  private publishRows(
    items: readonly TreeRenderItem<Value>[],
    startIndex: number,
    endIndex: number,
    width: number,
    context: RenderContext | undefined,
  ): void {
    for (let index = startIndex; index < endIndex; index += 1) {
      const item = items[index];
      if (item === undefined) continue;
      const selection = this.selectionFromItem(item);
      context?.publish({
        id: this.pointerRegionId?.(selection) ?? `tree-node-${item.node.id}`,
        column: 0,
        row: index - startIndex,
        width,
        height: 1,
        activateOnRelease: true,
        handlePointer: (intent: PointerIntent): void => this.handlePointer(index, intent),
      });
    }
  }

  private handlePointer(index: number, intent: PointerIntent): void {
    if (intent.kind === "dismiss") {
      if (this.onDismiss !== undefined) this.onDismiss();
      else this.onCancel?.();
      return;
    }
    if (intent.kind === "scroll") {
      this.moveSelection(intent.delta, false);
      return;
    }
    if (this.flatten()[index] === undefined) return;
    this.setIndex(index, true);
    if (intent.kind === "activate") this.selectSelected();
  }

  private flatten(): readonly FlatNode<Value>[] {
    const hierarchy = this.buildHierarchy();
    const result: FlatNode<Value>[] = [];
    const visited = new Set<string>();
    const visit = (node: TreeNode<Value>, depth: number): void => {
      if (visited.has(node.id)) return;
      visited.add(node.id);
      const children = hierarchy.childrenById.get(node.id) ?? [];
      const hasChildren = children.length > 0;
      const expanded = hasChildren && this.isExpanded(node.id);
      result.push({
        node,
        depth,
        parentId: hierarchy.parentById.get(node.id),
        hasChildren,
        expanded,
      });
      if (expanded) {
        for (const child of children) visit(child, depth + 1);
      }
    };
    for (const root of hierarchy.roots) visit(root, 0);
    return result;
  }

  private buildHierarchy(): TreeHierarchy<Value> {
    const nodesById = new Map<string, TreeNode<Value>>();
    const parentById = new Map<string, string | undefined>();
    const childrenById = new Map<string, TreeNode<Value>[]>();
    const roots: TreeNode<Value>[] = [];
    if (this.hierarchyMode === "nested") {
      const visit = (node: TreeNode<Value>, parentId: string | undefined): void => {
        if (nodesById.has(node.id)) return;
        nodesById.set(node.id, node);
        parentById.set(node.id, parentId);
        const children = [...(node.children ?? [])];
        childrenById.set(node.id, children);
        for (const child of children) visit(child, node.id);
      };
      for (const root of this.nodes) {
        roots.push(root);
        visit(root, undefined);
      }
      return { roots, nodesById, parentById, childrenById };
    }

    for (const node of this.nodes) {
      if (!nodesById.has(node.id)) nodesById.set(node.id, node);
      childrenById.set(node.id, []);
    }
    for (const node of this.nodes) {
      const parentId = node.parentId ?? undefined;
      if (parentId === undefined || !nodesById.has(parentId) || parentId === node.id) {
        roots.push(node);
        parentById.set(node.id, undefined);
        continue;
      }
      parentById.set(node.id, parentId);
      childrenById.get(parentId)?.push(node);
    }
    return { roots, nodesById, parentById, childrenById };
  }

  private seedExpanded(nodes: readonly TreeNode<Value>[]): void {
    const visit = (node: TreeNode<Value>): void => {
      if (node.expanded === true) {
        this.expandedIds.add(node.id);
        this.collapsedIds.delete(node.id);
      } else if (node.expanded === false && this.defaultExpanded) {
        this.collapsedIds.add(node.id);
      }
      for (const child of node.children ?? []) visit(child);
    };
    for (const node of nodes) visit(node);
  }

  private isExpanded(id: string): boolean {
    return this.defaultExpanded ? !this.collapsedIds.has(id) : this.expandedIds.has(id);
  }

  private isBranchFoldable(id: string): boolean {
    const hierarchy = this.buildHierarchy();
    if ((hierarchy.childrenById.get(id)?.length ?? 0) === 0) return false;
    const parentId = hierarchy.parentById.get(id);
    if (parentId === undefined) return true;
    return (hierarchy.childrenById.get(parentId)?.length ?? 0) > 1;
  }

  private findBranchSegmentStart(
    direction: "up" | "down",
    flat: readonly FlatNode<Value>[],
  ): number {
    const selected = flat[this.index];
    if (selected === undefined) return this.index;
    const indexById = new Map(flat.map((item, index) => [item.node.id, index]));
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
        if (firstChild === undefined) return indexById.get(currentId) ?? this.index;
        if (children.length > 1) return indexById.get(firstChild) ?? this.index;
        currentId = firstChild;
      }
    }
    while (true) {
      const parentId = parentById.get(currentId);
      if (parentId === undefined) return indexById.get(currentId) ?? this.index;
      const children = childrenById.get(parentId) ?? [];
      if (children.length > 1) {
        const segmentStart = indexById.get(currentId);
        if (segmentStart !== undefined && segmentStart < this.index) return segmentStart;
      }
      currentId = parentId;
    }
  }

  private expandOrDescend(current: FlatNode<Value> | undefined): void {
    if (current === undefined || !current.hasChildren) return;
    if (!current.expanded) {
      this.toggleExpanded(current.node.id);
      return;
    }
    this.moveSelection(1, false);
  }

  private collapseOrAscend(current: FlatNode<Value> | undefined): void {
    if (current === undefined) return;
    if (current.expanded) {
      this.toggleExpanded(current.node.id);
      return;
    }
    if (current.parentId === undefined) return;
    this.setSelectedId(current.parentId);
  }

  private handleEvent(event: TuiInputEvent): void {
    if (event.type === "key") {
      this.handleInput(event.data);
      return;
    }
    if (event.action === "wheel") this.moveSelection(event.delta, false);
  }

  private setIndex(index: number, notify: boolean): void {
    const next = this.normalizeIndex(index);
    if (next === this.index) return;
    this.index = next;
    if (notify) {
      const selection = this.getSelection();
      if (selection !== undefined) this.onSelectionChange?.(selection);
    }
  }

  private restoreSelection(id: string | undefined): void {
    const index = id === undefined ? undefined : this.findVisibleIndex(id);
    this.index = this.normalizeIndex(index ?? this.index);
  }

  private findVisibleIndex(id: string): number | undefined {
    const index = this.flatten().findIndex((item) => item.node.id === id);
    return index < 0 ? undefined : index;
  }

  private normalizeIndex(index: number): number {
    const count = this.flatten().length;
    if (count === 0) return 0;
    return Math.max(0, Math.min(Number.isFinite(index) ? Math.floor(index) : 0, count - 1));
  }

  private viewportStart(count: number, rows: number): number {
    const requested =
      this.viewportAlignment === "center"
        ? this.index - Math.floor(rows / 2)
        : this.index - rows + 1;
    return Math.max(0, Math.min(requested, count - rows));
  }

  private toRenderItem(item: FlatNode<Value>, index: number): TreeRenderItem<Value> {
    return {
      node: item.node,
      value: item.node.value,
      index,
      depth: item.depth,
      parentId: item.parentId,
      hasChildren: item.hasChildren,
      expanded: item.expanded,
      foldable: this.isBranchFoldable(item.node.id),
      selected: index === this.index,
    };
  }

  private selectionFromItem(item: TreeRenderItem<Value>): TreeSelection<Value> {
    return { node: item.node, value: item.value, index: item.index };
  }

  private runCallback(callback: () => void | Promise<void> | undefined): void {
    try {
      void Promise.resolve(callback()).catch((error: unknown) => this.onError?.(error));
    } catch (error: unknown) {
      this.onError?.(error);
    }
  }
}
