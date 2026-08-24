import {
  VirtualList,
  type VirtualListDataSource,
  type VirtualListResult,
  type VirtualListRow,
  type VirtualListViewport,
  type VirtualListWindow,
} from "@sytui/core";
import {
  VirtualizationController,
  type ControllerInput,
  type VirtualizationSnapshot,
} from "@sytui/controllers";
import {
  contractErrorContext,
  contractFailure,
  SYTUI_CORE_CONTRACT_ID,
  SYTUI_CORE_REVISION,
} from "@sytui/spec";
import {
  type UIActionBinding,
  type UIChild,
  type UICommonProps,
  type UIElement,
  View as NativeView,
} from "@sytui/jsx";
import { createActionBinding } from "./actions.ts";
import { MAX_SCROLL_OFFSET, ScrollArea } from "./scroll-area.ts";
import {
  cells,
  disableBindings,
  fraction,
  mergeInteraction,
  mergeLayout,
  withRole,
  withRelationships,
} from "./component-helpers.ts";
import { cleanProps, scopedNodeId, scopedView } from "./component-utils.ts";
import { EmptyState, FailureState } from "./states.ts";

/** Fixed style lengths stay within the shared style validator's cell bound. */
const MAX_SPACER_HEIGHT = 32_768;
const MAX_SPACER_CHUNKS = Math.ceil(MAX_SCROLL_OFFSET / MAX_SPACER_HEIGHT);
/** Keep ordinary row renderers below the core scene node admission bound. */
const MAX_RENDERED_ROWS = 512;

/** Context supplied to a row renderer without exposing the virtualizer state. */
export interface VirtualizedListRenderContext<Item> {
  readonly row: VirtualListRow<Item>;
  readonly window: VirtualListWindow<Item>;
}

/** Produces the authored content for one materialized row. */
export type VirtualizedListRenderItem<Item> = (
  item: Item,
  context: VirtualizedListRenderContext<Item>,
) => UIChild;

/** Options shared by the pure component and its stateful factory. */
export interface VirtualizedListOptions<Item> extends UICommonProps {
  readonly source: VirtualListDataSource<Item>;
  readonly viewport: VirtualListViewport;
  readonly renderItem: VirtualizedListRenderItem<Item>;
  /** Logical rows retained on either side of the viewport. */
  readonly overscan?: number;
  /** Fixed terminal-cell height shared by every logical row. */
  readonly rowHeight?: number;
  readonly label?: string;
  readonly emptyLabel?: string;
  /** Optional caller-owned controller for keyboard and pointer dispatch. */
  readonly controller?: VirtualizationController;
}

/** State and operations retained by a virtualized surface between renders. */
export interface VirtualizedListModel<Item> {
  readonly list: VirtualList<Item>;
  readonly controller: VirtualizationController | undefined;
  materialize(): VirtualListResult<VirtualListWindow<Item>>;
  render(): UIElement;
  scrollTo(offset: number): VirtualListResult<VirtualListWindow<Item>>;
  scrollBy(delta: number): VirtualListResult<VirtualListWindow<Item>>;
  dispatch(input: ControllerInput): VirtualListResult<VirtualListWindow<Item>>;
  resize(viewport: VirtualListViewport): VirtualListResult<VirtualListWindow<Item>>;
  update(source: VirtualListDataSource<Item>): VirtualListResult<VirtualListWindow<Item>>;
}

/** Creates a retained virtualized list model for repeated scroll/resize renders. */
export function createVirtualizedList<Item>(
  options: VirtualizedListOptions<Item>,
): VirtualizedListModel<Item> {
  return new VirtualizedListModelImpl(options);
}

/**
 * Renders only the bounded materialized window of a keyed source.
 *
 * The component is intentionally pure at the authoring boundary: callers that
 * need to retain cache state use `createVirtualizedList`, while a one-shot
 * render can use this factory directly.
 */
export function VirtualizedList<Item>(options: VirtualizedListOptions<Item>): UIElement {
  try {
    return createVirtualizedList(options).render();
  } catch (cause: unknown) {
    return failureSurface(options, cause);
  }
}

class VirtualizedListModelImpl<Item> implements VirtualizedListModel<Item> {
  readonly list: VirtualList<Item>;
  readonly controller: VirtualizationController | undefined;
  readonly #options: VirtualizedListOptions<Item>;
  #rejection: string | undefined;

  constructor(options: VirtualizedListOptions<Item>) {
    validateRenderCapacity(options.source.count, options.viewport.rows, options.rowHeight);
    this.#options = options;
    this.list = new VirtualList({
      source: options.source,
      viewport: options.viewport,
      overscan: options.overscan,
      rowHeight: options.rowHeight,
    });
    this.controller =
      options.controller ??
      defaultController(this.list.source.count, logicalViewportRows(this.list), this.list.overscan);
    validateController(this.controller, this.list);
  }

  materialize(): VirtualListResult<VirtualListWindow<Item>> {
    const synchronized = this.synchronizeController();
    if (!synchronized.ok) return synchronized;
    return this.list.materialize();
  }

  render(): UIElement {
    if (this.#rejection !== undefined) {
      return FailureState({
        ...commonSurfaceProps(this.#options),
        label: this.#options.label ?? "virtualized list",
        message: "virtualized list update rejected",
        description: this.#rejection,
      });
    }
    const materialized = this.materialize();
    if (!materialized.ok) return failureSurface(this.#options, materialized.error);
    if (materialized.value.totalCount === 0) {
      return EmptyState({
        ...commonSurfaceProps(this.#options),
        label: this.#options.label ?? "virtualized list",
        message: this.#options.emptyLabel ?? "no items",
      });
    }

    try {
      return renderWindow(this.#options, this.controller, materialized.value);
    } catch (cause: unknown) {
      return failureSurface(this.#options, cause);
    }
  }

  scrollTo(offset: number): VirtualListResult<VirtualListWindow<Item>> {
    if (this.controller !== undefined) {
      const controlled = this.controller.scrollTo(offset);
      if (!controlled.ok) return controllerFailure("virtualization.scroll", controlled.error.code);
    } else {
      const moved = this.list.scrollTo(offset);
      if (!moved.ok) return moved;
    }
    return this.materializeAtCurrentController();
  }

  scrollBy(delta: number): VirtualListResult<VirtualListWindow<Item>> {
    if (this.controller !== undefined) {
      const controlled = this.controller.dispatch({
        kind: "command",
        commandId: "virtualization.scroll",
        amount: delta,
      });
      if (!controlled.ok) return controllerFailure("virtualization.scroll", controlled.error.code);
    } else {
      const moved = this.list.scrollBy(delta);
      if (!moved.ok) return moved;
    }
    return this.materializeAtCurrentController();
  }

  dispatch(input: ControllerInput): VirtualListResult<VirtualListWindow<Item>> {
    if (this.controller === undefined) {
      return this.dispatchWithoutController(input);
    }
    const controlled = this.controller.dispatch(input);
    if (!controlled.ok) return controllerFailure("virtualization.dispatch", controlled.error.code);
    return this.materializeAtCurrentController();
  }

  resize(viewport: VirtualListViewport): VirtualListResult<VirtualListWindow<Item>> {
    // The core virtualizer permits a larger materialized window than the UI
    // scene can safely lower. Reject the resize before mutating either the
    // list or its controller so a later render cannot bypass the UI cap.
    if (renderCapacityExceeded(this.list.source.count, viewport.rows, this.list.rowHeight)) {
      const rejected = renderCapacityFailure();
      this.#rejection = rejected.ok ? undefined : rejected.error.remedy;
      return rejected;
    }
    const resized = this.list.resize(viewport);
    if (!resized.ok) return resized;
    if (this.controller !== undefined) {
      const controlled = this.controller.resize(logicalViewportRows(this.list));
      if (!controlled.ok) return controllerFailure("virtualization.resize", controlled.error.code);
    }
    return this.materializeAtCurrentController();
  }

  update(source: VirtualListDataSource<Item>): VirtualListResult<VirtualListWindow<Item>> {
    if (this.controller !== undefined && source.count !== this.controller.snapshot.itemCount) {
      const rejected = controllerFailure("virtualization.update", "item-count-mismatch");
      this.#rejection = rejected.ok ? undefined : rejected.error.remedy;
      return rejected;
    }
    const updated = this.list.update(source);
    if (!updated.ok) {
      this.#rejection = "repair the bounded keyed data source and retry";
      return updated;
    }
    this.#rejection = undefined;
    return this.materializeAtCurrentController();
  }

  private materializeAtCurrentController(): VirtualListResult<VirtualListWindow<Item>> {
    const synchronized = this.synchronizeController();
    if (!synchronized.ok) return synchronized;
    return this.list.materialize();
  }

  private dispatchWithoutController(
    input: ControllerInput,
  ): VirtualListResult<VirtualListWindow<Item>> {
    if (input.kind === "command" && input.commandId === "virtualization.resize") {
      const logicalRows = input.amount;
      if (logicalRows === undefined || !Number.isSafeInteger(logicalRows) || logicalRows < 1) {
        return controllerFailure("virtualization.dispatch", "invalid-viewport-size");
      }
      const rows = logicalRows * this.list.rowHeight;
      if (!Number.isSafeInteger(rows)) {
        return controllerFailure("virtualization.dispatch", "viewport-size-out-of-range");
      }
      return this.resize({ columns: this.list.viewport.columns, rows });
    }

    const delta = dispatchScrollDelta(input);
    if (delta === undefined || delta === 0) {
      return controllerFailure("virtualization.dispatch", "unsupported-scroll-input");
    }
    const moved = this.list.scrollBy(delta);
    if (!moved.ok) return moved;
    return moved;
  }

  private synchronizeController(): VirtualListResult<VirtualListWindow<Item>> {
    if (this.controller === undefined) return this.list.materialize();
    const validation = validateController(this.controller, this.list);
    if (!validation.ok) return validation;
    if (this.controller.snapshot.offset !== this.list.offset) {
      const moved = this.list.scrollTo(this.controller.snapshot.offset);
      if (!moved.ok) return moved;
    }
    return this.list.materialize();
  }
}

function renderWindow<Item>(
  options: VirtualizedListOptions<Item>,
  controller: VirtualizationController | undefined,
  window: VirtualListWindow<Item>,
): UIElement {
  const label = options.label ?? "virtualized list";
  const rowHeight = window.rows[0]?.height ?? 1;
  const geometry = resolveWindowGeometry(window, rowHeight);
  const sourceRows = window.rows.filter(
    (row) => row.index >= geometry.renderStart && row.index < geometry.renderEnd,
  );
  const rows = sourceRows.map((row) =>
    scopedView(
      cleanProps({
        label: `row ${row.key}`,
        children: options.renderItem(row.item, { row, window }),
        style: mergeInteraction(
          mergeLayout(undefined, {
            direction: "column",
            width: fraction(1),
            height: cells(row.height),
            overflow: "clip",
          }),
          // The scroll area is the composite's sole focus stop. A row wrapper
          // is structural; callers can still expose focusable controls inside
          // the row renderer without adding a second row-level stop.
          { disabled: false, focusable: false },
        ),
        semantics: withRole({ value: String(row.index) }, "listitem", `row ${row.key}`),
      }),
      options.id,
      "virtual-row",
      row.key,
      row.index,
    ),
  );
  const before = geometry.usesGlobalOrigin ? spacerChunks(geometry.beforeHeight) : [];
  const after = geometry.usesGlobalOrigin ? [] : spacerChunks(geometry.afterHeight);
  const scrollBindings = listBindings(options, label);
  const viewport = ScrollArea({
    label: `${label} viewport`,
    offsetRow: geometry.sceneOffsetRow,
    semantics: withRole(
      { value: `row ${String(geometry.logicalOffsetRow)}` },
      "region",
      `${label} viewport`,
    ),
    style: {
      interaction: {
        disabled: options.style?.interaction?.disabled === true,
        focusable: options.style?.interaction?.disabled !== true,
      },
    },
    bindings: scrollBindings,
    children: [...before, ...rows, ...after],
  });
  const visibleValue = `${window.visibleStart + 1}-${window.visibleEnd} of ${window.totalCount}`;
  const visibleRowIds = sourceRows
    .filter((row) => row.index >= window.visibleStart && row.index < window.visibleEnd)
    .map((row) => scopedNodeId(options.id, "virtual-row", row.key, row.index))
    .filter((id): id is NonNullable<typeof id> => id !== undefined);
  return NativeView(
    cleanProps({
      ...commonSurfaceProps(options),
      label,
      children: [viewport, ...(options.children === undefined ? [] : [options.children])],
      style: mergeInteraction(
        mergeLayout(options.style, { direction: "column", overflow: "clip" }),
        { disabled: options.style?.interaction?.disabled === true, focusable: false },
      ),
      semantics: withRole(
        withRelationships(
          { ...options.semantics, value: options.semantics?.value ?? visibleValue },
          visibleRowIds,
        ),
        "list",
        label,
      ),
    }),
  );
}

interface VirtualWindowGeometry {
  readonly logicalOffsetRow: number;
  readonly sceneOffsetRow: number;
  readonly usesGlobalOrigin: boolean;
  readonly beforeHeight: number;
  readonly afterHeight: number;
  readonly renderStart: number;
  readonly renderEnd: number;
}

function resolveWindowGeometry(
  window: VirtualListWindow<unknown>,
  rowHeight: number,
): VirtualWindowGeometry {
  const logicalOffsetRow = checkedCellExtent(window.offset, rowHeight, "virtualized list offset");
  const visibleRows = window.visibleEnd - window.visibleStart;
  if (visibleRows > MAX_RENDERED_ROWS) {
    throw new Error("virtualized viewport exceeds the bounded materialization limit");
  }

  const contextLimit = Math.max(0, MAX_RENDERED_ROWS - visibleRows);
  const maxSpacerRows = Math.floor(MAX_SCROLL_OFFSET / rowHeight);
  const beforeRows = Math.min(
    window.visibleStart - window.start,
    Math.floor(contextLimit / 2),
    maxSpacerRows,
  );
  const afterRows = Math.min(
    window.end - window.visibleEnd,
    contextLimit - beforeRows,
    maxSpacerRows,
  );
  const renderStart = window.visibleStart - beforeRows;
  const renderEnd = window.visibleEnd + afterRows;
  const beforeHeight = checkedCellExtent(renderStart, rowHeight, "virtualized list prefix");
  const afterHeight = checkedCellExtent(afterRows, rowHeight, "virtualized list suffix");
  const usesGlobalOrigin = logicalOffsetRow <= MAX_SCROLL_OFFSET;

  return {
    logicalOffsetRow,
    sceneOffsetRow: usesGlobalOrigin
      ? logicalOffsetRow
      : checkedCellExtent(beforeRows, rowHeight, "virtualized list virtual origin"),
    usesGlobalOrigin,
    beforeHeight,
    afterHeight,
    renderStart,
    renderEnd,
  };
}

function checkedCellExtent(rowCount: number, rowHeight: number, label: string): number {
  const extent = rowCount * rowHeight;
  if (!Number.isSafeInteger(extent) || extent < 0) {
    throw new Error(`${label} exceeds the supported cell range`);
  }
  return extent;
}

function spacerChunks(height: number): readonly UIElement[] {
  if (!Number.isSafeInteger(height) || height < 0 || height > MAX_SCROLL_OFFSET) {
    throw new Error("virtualized spacer exceeds the bounded scene scroll range");
  }
  const chunks: UIElement[] = [];
  let remaining = height;
  while (remaining > 0 && chunks.length < MAX_SPACER_CHUNKS) {
    const chunk = Math.min(MAX_SPACER_HEIGHT, remaining);
    chunks.push(
      NativeView({
        style: {
          layout: { width: fraction(1), height: cells(chunk), overflow: "clip" },
          interaction: { disabled: true, focusable: false, pointerEvents: "none" },
        },
      }),
    );
    remaining -= chunk;
  }
  if (remaining > 0) throw new Error("virtualized spacer chunk count exceeded");
  return chunks;
}

function commonSurfaceProps<Item>(
  options: VirtualizedListOptions<Item>,
): Readonly<Record<string, unknown>> {
  const {
    children: _children,
    source: _source,
    renderItem: _renderItem,
    viewport: _viewport,
    overscan: _overscan,
    rowHeight: _rowHeight,
    label: _label,
    emptyLabel: _emptyLabel,
    controller: _controller,
    bindings: _bindings,
    ...rest
  } = options;
  return cleanProps(rest);
}

function failureSurface<Item>(options: VirtualizedListOptions<Item>, _cause: unknown): UIElement {
  return FailureState({
    ...commonSurfaceProps(options),
    label: options.label ?? "virtualized list",
    message: "unable to render virtualized list",
    description: "repair the bounded list source and retry",
  });
}

function defaultController(
  itemCount: number,
  viewportSize: number,
  overscan: number,
): VirtualizationController | undefined {
  try {
    return new VirtualizationController({ itemCount, viewportSize, overscan });
  } catch (cause: unknown) {
    if (cause instanceof Error && cause.name === "ControllerInputError") return undefined;
    throw cause;
  }
}

function logicalViewportRows<Item>(list: VirtualList<Item>): number {
  return Math.max(1, Math.ceil(list.viewport.rows / list.rowHeight));
}

function validateRenderCapacity(
  sourceCount: number,
  viewportRows: number,
  rowHeight: number | undefined,
): void {
  if (renderCapacityExceeded(sourceCount, viewportRows, rowHeight))
    throw new Error("virtualized viewport exceeds the bounded materialization limit");
}

function renderCapacityExceeded(
  sourceCount: number,
  viewportRows: number,
  rowHeight: number | undefined,
): boolean {
  if (!Number.isSafeInteger(sourceCount) || sourceCount < 1) return false;
  const height = rowHeight ?? 1;
  if (!Number.isSafeInteger(viewportRows) || !Number.isSafeInteger(height) || height < 1)
    return false;
  const visibleRows = Math.min(sourceCount, Math.max(1, Math.ceil(viewportRows / height)));
  return visibleRows > MAX_RENDERED_ROWS;
}

function renderCapacityFailure(): VirtualListResult<never> {
  return contractFailure({
    code: "SYTUI_BOUNDARY_MALFORMED_VALUE",
    class: "invalid-input",
    operation: "schema.validate",
    expected: ["a viewport with at most 512 visible rows"],
    received: ["visible-row-cap"],
    remedy: "reduce the virtualized list viewport before rendering and retry",
    context: contractErrorContext({
      contractId: SYTUI_CORE_CONTRACT_ID,
      contractRevision: SYTUI_CORE_REVISION,
    }),
  });
}

function dispatchScrollDelta(input: ControllerInput): number | undefined {
  if (input.kind === "keyboard") {
    if (input.key === "ArrowDown") return 1;
    if (input.key === "ArrowUp") return -1;
    return undefined;
  }
  if (input.kind === "pointer") {
    return input.gesture === "scroll" && Number.isSafeInteger(input.delta)
      ? input.delta
      : undefined;
  }
  return input.commandId === "virtualization.scroll" && Number.isSafeInteger(input.amount)
    ? input.amount
    : undefined;
}

function validateController<Item>(
  controller: VirtualizationController | undefined,
  list: VirtualList<Item>,
): VirtualListResult<VirtualListWindow<Item>> {
  if (controller === undefined) return list.materialize();
  const snapshot: VirtualizationSnapshot = controller.snapshot;
  if (
    snapshot.itemCount !== list.source.count ||
    snapshot.viewportSize !== logicalViewportRows(list) ||
    snapshot.overscan !== list.overscan
  ) {
    return controllerFailure("virtualization.validate", "controller-shape-mismatch");
  }
  return list.materialize();
}

function listBindings<Item>(
  options: VirtualizedListOptions<Item>,
  label: string,
): readonly UIActionBinding[] {
  const bindings =
    options.bindings ??
    Object.freeze([
      createActionBinding({
        commandId: "virtualization.scroll",
        title: `scroll ${label}`,
        keyboardRoutes: Object.freeze([
          Object.freeze({ keys: Object.freeze(["ArrowUp"]) }),
          Object.freeze({ keys: Object.freeze(["ArrowDown"]) }),
        ]),
        pointerRoutes: Object.freeze([Object.freeze({ gesture: "scroll" as const, button: null })]),
      }),
    ]);
  return options.style?.interaction?.disabled === true
    ? (disableBindings(bindings) ?? [])
    : bindings;
}

function controllerFailure(
  operation:
    | "virtualization.dispatch"
    | "virtualization.resize"
    | "virtualization.scroll"
    | "virtualization.update"
    | "virtualization.validate",
  received: string,
): VirtualListResult<never> {
  return contractFailure({
    code: "SYTUI_BOUNDARY_MALFORMED_VALUE",
    class: "invalid-input",
    operation: "schema.validate",
    expected: ["a virtualization controller matching the list source and viewport"],
    received: [received],
    remedy: `repair the virtualization controller for ${operation} and retry`,
    context: contractErrorContext({
      contractId: SYTUI_CORE_CONTRACT_ID,
      contractRevision: SYTUI_CORE_REVISION,
    }),
  });
}

export type {
  VirtualListDataSource,
  VirtualListResult,
  VirtualListRow,
  VirtualListViewport,
  VirtualListWindow,
};
