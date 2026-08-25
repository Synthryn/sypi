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

export interface FlatNode<Value> {
  readonly node: TreeNode<Value>;
  readonly depth: number;
  readonly parentId: string | undefined;
  readonly hasChildren: boolean;
  readonly expanded: boolean;
}

export interface TreeHierarchy<Value> {
  readonly roots: readonly TreeNode<Value>[];
  readonly nodesById: ReadonlyMap<string, TreeNode<Value>>;
  readonly parentById: ReadonlyMap<string, string | undefined>;
  readonly childrenById: ReadonlyMap<string, readonly TreeNode<Value>[]>;
}

export interface RenderedTreeRow {
  readonly fixed: string;
  readonly body: string;
  readonly anchorColumn: number;
  readonly selected: boolean;
}

export const MIN_VISIBLE_ANCHOR_CONTENT_WIDTH = 4;
export const MAX_VISIBLE_ANCHOR_CONTENT_WIDTH = 20;
export const MIN_ANCHOR_CONTEXT_WIDTH = 2;
export const MAX_ANCHOR_CONTEXT_WIDTH = 12;

export function widthOf(value: number): number {
  return Number.isFinite(value) ? Math.max(1, Math.floor(value)) : 1;
}

export function rowsOf(value: number): number {
  return Number.isFinite(value) ? Math.max(1, Math.floor(value)) : 1;
}
