import type {
  CancelClaim,
  Component,
  PointerIntent,
  RenderContext,
  TuiInputEvent,
  TuiInputLayer,
} from "@synthryn/sypi-tui";
import { fitLine } from "./layout.ts";
import { clampLines } from "./width.ts";

export interface TreeNode<Value> {
  readonly id: string;
  readonly label: string;
  readonly value?: Value;
  readonly description?: string;
  readonly children?: readonly TreeNode<Value>[];
  readonly expanded?: boolean;
  readonly disabled?: boolean;
}

export interface TreeSelection<Value> {
  readonly node: TreeNode<Value>;
  readonly value: Value | undefined;
  readonly index: number;
}

export interface TreeTheme {
  readonly selected?: (text: string) => string;
  readonly disabled?: (text: string) => string;
  readonly description?: (text: string) => string;
  readonly empty?: (text: string) => string;
}

export interface TreeOptions<Value> {
  readonly nodes: readonly TreeNode<Value>[];
  readonly initialIndex?: number;
  readonly expandedIds?: readonly string[];
  readonly emptyState?: string;
  readonly theme?: TreeTheme;
  readonly onSelect?: (selection: TreeSelection<Value>) => void;
  readonly onSelectionChange?: (selection: TreeSelection<Value>) => void;
  readonly onCancel?: () => void;
}

interface FlatNode<Value> {
  readonly node: TreeNode<Value>;
  readonly depth: number;
  readonly parentId: string | undefined;
  readonly hasChildren: boolean;
  readonly expanded: boolean;
}

function widthOf(value: number): number {
  return Number.isFinite(value) ? Math.max(1, Math.floor(value)) : 1;
}

function rowsOf(value: number): number {
  return Number.isFinite(value) ? Math.max(1, Math.floor(value)) : 1;
}

/** A keyboard and pointer navigable hierarchical list with explicit expansion state. */
export class Tree<Value> implements Component {
  private nodes: readonly TreeNode<Value>[];
  private readonly emptyState: string;
  private readonly theme: TreeTheme;
  private readonly onSelect: ((selection: TreeSelection<Value>) => void) | undefined;
  private readonly onSelectionChange: ((selection: TreeSelection<Value>) => void) | undefined;
  private readonly onCancel: (() => void) | undefined;
  private readonly expandedIds: Set<string>;
  private readonly claim: CancelClaim;
  private readonly layer: TuiInputLayer;
  private index: number;
  private disposed = false;

  constructor(options: TreeOptions<Value>) {
    this.nodes = [...options.nodes];
    this.emptyState = options.emptyState ?? "no items available";
    this.theme = options.theme ?? {};
    this.onSelect = options.onSelect;
    this.onSelectionChange = options.onSelectionChange;
    this.onCancel = options.onCancel;
    this.expandedIds = new Set(options.expandedIds ?? []);
    this.seedExpanded(this.nodes);
    this.index = this.normalizeIndex(options.initialIndex ?? 0);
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

  setNodes(nodes: readonly TreeNode<Value>[]): void {
    this.nodes = [...nodes];
    this.index = this.normalizeIndex(this.index);
  }

  setSelectedIndex(index: number): void {
    this.setIndex(index, true);
  }

  toggleExpanded(id = this.flatten()[this.index]?.node.id): boolean {
    if (id === undefined) return false;
    const node = this.findNode(id, this.nodes);
    if (node?.children === undefined || node.children.length === 0) return false;
    if (this.expandedIds.has(id)) this.expandedIds.delete(id);
    else this.expandedIds.add(id);
    this.index = this.normalizeIndex(this.index);
    return true;
  }

  handleInput(data: string): void {
    const current = this.flatten()[this.index];
    if (data === "\x1b[A") this.move(-1);
    else if (data === "\x1b[B") this.move(1);
    else if (data === "\x1b[5~") this.move(-5);
    else if (data === "\x1b[6~") this.move(5);
    else if (data === "\x1b[H") this.setIndex(0, true);
    else if (data === "\x1b[F") this.setIndex(this.flatten().length - 1, true);
    else if (data === "\x1b[C") this.expandOrDescend(current);
    else if (data === "\x1b[D") this.collapseOrAscend(current);
    else if (data === " ") this.toggleExpanded(current?.node.id);
    else if (data === "\r" || data === "\n") this.select();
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
    if (flat.length === 0) {
      const empty = this.theme.empty?.(this.emptyState) ?? this.emptyState;
      return clampLines([fitLine(empty, width)], width);
    }
    const budget = rows === undefined ? flat.length : rows;
    const start = Math.max(0, Math.min(this.index - budget + 1, flat.length - budget));
    const end = Math.min(flat.length, start + Math.max(1, budget));
    const lines: string[] = [];
    for (let index = start; index < end; index += 1) {
      const item = flat[index];
      if (item === undefined) continue;
      const prefix = `${"  ".repeat(item.depth)}${item.hasChildren ? (item.expanded ? "[-] " : "[+] ") : "    "}`;
      const body = `${prefix}${item.node.label}`;
      const text = item.node.disabled
        ? (this.theme.disabled?.(body) ?? body)
        : index === this.index
          ? (this.theme.selected?.(body) ?? body)
          : body;
      lines.push(fitLine(text, width));
      context?.publish({
        id: `tree-node-${item.node.id}`,
        column: 0,
        row: lines.length - 1,
        width,
        height: 1,
        handlePointer: (intent: PointerIntent): void => {
          if (intent.kind === "hover") this.setIndex(index, true);
          else if (intent.kind === "activate") {
            this.setIndex(index, true);
            this.select();
          }
        },
      });
      if (item.node.description !== undefined && rows === undefined) {
        lines.push(
          fitLine(
            this.theme.description?.(`    ${item.node.description}`) ??
              `    ${item.node.description}`,
            width,
          ),
        );
      }
    }
    return clampLines(rows === undefined ? lines : lines.slice(0, rows), width);
  }

  private flatten(): readonly FlatNode<Value>[] {
    const result: FlatNode<Value>[] = [];
    const visit = (
      nodes: readonly TreeNode<Value>[],
      depth: number,
      parentId: string | undefined,
    ): void => {
      for (const node of nodes) {
        const hasChildren = (node.children?.length ?? 0) > 0;
        const expanded = hasChildren && this.expandedIds.has(node.id);
        result.push({ node, depth, parentId, hasChildren, expanded });
        if (expanded && node.children !== undefined) visit(node.children, depth + 1, node.id);
      }
    };
    visit(this.nodes, 0, undefined);
    return result;
  }

  private seedExpanded(nodes: readonly TreeNode<Value>[]): void {
    for (const node of nodes) {
      if (node.expanded === true) this.expandedIds.add(node.id);
      if (node.children !== undefined) this.seedExpanded(node.children);
    }
  }

  private findNode(id: string, nodes: readonly TreeNode<Value>[]): TreeNode<Value> | undefined {
    for (const node of nodes) {
      if (node.id === id) return node;
      const nested = node.children === undefined ? undefined : this.findNode(id, node.children);
      if (nested !== undefined) return nested;
    }
    return undefined;
  }

  private expandOrDescend(current: FlatNode<Value> | undefined): void {
    if (current === undefined || !current.hasChildren) return;
    if (!current.expanded) {
      this.toggleExpanded(current.node.id);
      return;
    }
    this.move(1);
  }

  private collapseOrAscend(current: FlatNode<Value> | undefined): void {
    if (current === undefined) return;
    if (current.expanded) {
      this.toggleExpanded(current.node.id);
      return;
    }
    if (current.parentId === undefined) return;
    const parentIndex = this.flatten().findIndex((item) => item.node.id === current.parentId);
    if (parentIndex >= 0) this.setIndex(parentIndex, true);
  }

  private handleEvent(event: TuiInputEvent): void {
    if (event.type === "key") {
      this.handleInput(event.data);
      return;
    }
    if (event.action === "wheel") this.move(event.delta);
  }

  private move(delta: number): void {
    this.setIndex(this.index + Math.trunc(delta), true);
  }

  private select(): void {
    const selection = this.getSelection();
    if (selection !== undefined && !selection.node.disabled) this.onSelect?.(selection);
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

  private normalizeIndex(index: number): number {
    const count = this.flatten().length;
    if (count === 0) return 0;
    return Math.max(0, Math.min(Number.isFinite(index) ? Math.floor(index) : 0, count - 1));
  }
}
