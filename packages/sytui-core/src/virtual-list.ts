import {
  SYTUI_CORE_CONTRACT_ID,
  SYTUI_CORE_REVISION,
  contractErrorContext,
  contractFailure,
  contractSuccess,
  type ContractResult,
  type SceneSnapshot,
} from "@sytui/spec";

import { renderScene, type SceneRenderOptions, type SceneRenderResult } from "./render-pipeline.ts";

/** Maximum logical records accepted by the fixed-row virtual list. */
export const MAX_VIRTUAL_LIST_ITEMS = 1_000_000;
/** Maximum rows rendered on either side of the visible range. */
export const MAX_VIRTUAL_LIST_OVERSCAN = 1_024;
/** Maximum fixed row height in terminal cells. */
export const MAX_VIRTUAL_LIST_ROW_HEIGHT = 1_024;
/** Maximum rows a single materialization may retain. */
export const MAX_VIRTUAL_LIST_MATERIALIZED_ROWS = 65_536;
const MAX_VIRTUAL_LIST_KEY_LENGTH = 256;
const MAX_SAFE_REVISION = 18_446_744_073_709_551_615n;

export interface VirtualListViewport {
  readonly columns: number;
  readonly rows: number;
}

/**
 * A lazy, keyed source. The virtualizer calls these functions only for uncached
 * rows in the materialized range; callers must keep keys unique for the whole source.
 */
export interface VirtualListDataSource<Item> {
  readonly count: number;
  readonly getKey: (index: number) => string;
  readonly getItem: (index: number) => Item;
}

export interface VirtualListOptions<Item> {
  readonly source: VirtualListDataSource<Item>;
  readonly viewport: VirtualListViewport;
  /** Number of logical rows retained before and after the visible range. */
  readonly overscan?: number;
  /** Fixed height in terminal cells for every logical row. */
  readonly rowHeight?: number;
}

export interface VirtualListRow<Item> {
  readonly index: number;
  readonly key: string;
  readonly item: Item;
  /** Top edge in terminal cells relative to the list content origin. */
  readonly offset: number;
  readonly height: number;
}

export type VirtualListInvalidationReason = "data" | "explicit" | "initial" | "resize" | "scroll";

/**
 * The only rows exposed to a renderer. `rows` includes bounded overscan while
 * `visibleStart`/`visibleEnd` identify rows that intersect the viewport.
 */
export interface VirtualListWindow<Item> {
  readonly totalCount: number;
  readonly totalRows: number;
  readonly viewport: VirtualListViewport;
  /** Logical item offset, not a cell offset. */
  readonly offset: number;
  readonly visibleStart: number;
  readonly visibleEnd: number;
  readonly start: number;
  readonly end: number;
  readonly rows: readonly VirtualListRow<Item>[];
  /** Monotonic scene revision for a list instance. */
  readonly revision: bigint;
  /** Monotonic invalidation epoch for scheduler/cache consumers. */
  readonly invalidationEpoch: bigint;
  readonly invalidationReason: VirtualListInvalidationReason;
}

export type VirtualListResult<Value> = ContractResult<Value>;

/** A typed configuration error raised before a virtualizer can be created. */
export class VirtualListInputError extends Error {
  readonly code = "SYTUI_VIRTUAL_LIST_INVALID_INPUT" as const;

  constructor(message: string) {
    super(message);
    this.name = "VirtualListInputError";
  }
}

/**
 * A fixed-row, headless virtualizer for terminal-cell surfaces.
 *
 * It deliberately owns only range calculation and bounded row materialization.
 * Application state remains in the source, while a scene factory can lower the
 * returned window through the canonical `renderScene` path.
 */
export class VirtualList<Item> {
  #source: VirtualListDataSource<Item>;
  #count: number;
  #viewport: VirtualListViewport;
  #overscan: number;
  #rowHeight: number;
  #offset = 0;
  #revision = 1n;
  #invalidationEpoch = 0n;
  #invalidationReason: VirtualListInvalidationReason = "initial";
  #cache = new Map<number, VirtualListRow<Item>>();
  #seenKeys = new Set<string>();
  #window: VirtualListWindow<Item> | undefined;

  constructor(options: VirtualListOptions<Item>) {
    validateSource(options.source);
    validateViewport(options.viewport);
    const overscan = options.overscan ?? 2;
    const rowHeight = options.rowHeight ?? 1;
    validateOverscan(overscan);
    validateRowHeight(rowHeight);
    validateMaterializedCapacity(options.viewport.rows, rowHeight, overscan);

    this.#source = options.source;
    this.#count = options.source.count;
    this.#viewport = freezeViewport(options.viewport);
    this.#overscan = overscan;
    this.#rowHeight = rowHeight;
  }

  get source(): VirtualListDataSource<Item> {
    return this.#source;
  }

  get viewport(): VirtualListViewport {
    return this.#viewport;
  }

  get offset(): number {
    return this.#offset;
  }

  get overscan(): number {
    return this.#overscan;
  }

  get rowHeight(): number {
    return this.#rowHeight;
  }

  /** Materialize a cached window, visiting only visible plus overscan indices. */
  materialize(): VirtualListResult<VirtualListWindow<Item>> {
    if (this.#window !== undefined) return contractSuccess(this.#window);

    try {
      const window = this.#materializeWindow();
      this.#window = window;
      return contractSuccess(window);
    } catch (cause: unknown) {
      return virtualListFailure(cause, "materialize rows from the bounded data source");
    }
  }

  /** Move to an item offset; no-op moves do not invalidate the current window. */
  scrollTo(offset: number): VirtualListResult<VirtualListWindow<Item>> {
    if (!isSafeInteger(offset) || offset < 0) {
      return virtualListInputFailure("an integer item offset", String(offset));
    }
    const nextOffset = clampOffset(offset, this.#count, this.#visibleCount());
    if (nextOffset !== this.#offset) {
      this.#offset = nextOffset;
      this.#invalidate("scroll");
    }
    return this.materialize();
  }

  scrollBy(delta: number): VirtualListResult<VirtualListWindow<Item>> {
    if (!isSafeInteger(delta)) {
      return virtualListInputFailure("an integer item delta", String(delta));
    }
    const target = this.#offset + delta;
    if (!Number.isSafeInteger(target)) {
      return virtualListInputFailure("an item delta within the supported range", String(delta));
    }
    return this.scrollTo(target);
  }

  /** Resize the list viewport and invalidate width-dependent row projection. */
  resize(viewport: VirtualListViewport): VirtualListResult<VirtualListWindow<Item>> {
    try {
      validateViewport(viewport);
      validateMaterializedCapacity(viewport.rows, this.#rowHeight, this.#overscan);
    } catch (cause: unknown) {
      return virtualListFailure(cause, "a positive terminal-cell viewport");
    }
    if (viewport.columns !== this.#viewport.columns || viewport.rows !== this.#viewport.rows) {
      this.#viewport = freezeViewport(viewport);
      this.#offset = clampOffset(this.#offset, this.#count, this.#visibleCount());
      this.#invalidate("resize");
    }
    return this.materialize();
  }

  /** Replace the source and invalidate every cached row. */
  update(source: VirtualListDataSource<Item>): VirtualListResult<VirtualListWindow<Item>> {
    try {
      validateSource(source);
    } catch (cause: unknown) {
      return virtualListFailure(cause, "a bounded keyed data source");
    }
    this.#source = source;
    this.#count = source.count;
    this.#offset = clampOffset(this.#offset, this.#count, this.#visibleCount());
    this.#invalidate("data");
    return this.materialize();
  }

  /** Invalidate source-dependent row data without replacing the source. */
  invalidate(): VirtualListResult<VirtualListWindow<Item>> {
    this.#invalidate("explicit");
    return this.materialize();
  }

  #visibleCount(): number {
    return Math.max(1, Math.ceil(this.#viewport.rows / this.#rowHeight));
  }

  #invalidate(reason: VirtualListInvalidationReason): void {
    this.#revision = boundedIncrement(this.#revision, "virtual list revision");
    this.#invalidationEpoch = boundedIncrement(
      this.#invalidationEpoch,
      "virtual list invalidation epoch",
    );
    this.#invalidationReason = reason;
    if (reason !== "scroll") this.#cache = new Map<number, VirtualListRow<Item>>();
    this.#window = undefined;
  }

  #materializeWindow(): VirtualListWindow<Item> {
    const visibleCount = this.#visibleCount();
    const visibleStart = Math.min(this.#offset, this.#count);
    const visibleEnd = Math.min(this.#count, visibleStart + visibleCount);
    const start = Math.max(0, visibleStart - this.#overscan);
    const end = Math.min(this.#count, visibleEnd + this.#overscan);
    const rows: VirtualListRow<Item>[] = [];
    const seenKeys = this.#seenKeys;
    seenKeys.clear();

    for (let index = start; index < end; index += 1) {
      const previous = this.#cache.get(index);
      const key = previous?.key ?? this.#source.getKey(index);
      validateKey(key, index);
      if (seenKeys.has(key)) {
        throw new VirtualListInputError(`duplicate key in materialized range at index ${index}`);
      }
      seenKeys.add(key);

      const row =
        previous ??
        Object.freeze({
          index,
          key,
          item: this.#source.getItem(index),
          offset: checkedProduct(index, this.#rowHeight, "row offset"),
          height: this.#rowHeight,
        });
      rows.push(row);
    }

    const totalRows = checkedProduct(this.#count, this.#rowHeight, "total row extent");
    for (const cachedIndex of this.#cache.keys()) {
      if (cachedIndex < start || cachedIndex >= end) this.#cache.delete(cachedIndex);
    }
    for (const row of rows) this.#cache.set(row.index, row);
    seenKeys.clear();
    return Object.freeze({
      totalCount: this.#count,
      totalRows,
      viewport: this.#viewport,
      offset: this.#offset,
      visibleStart,
      visibleEnd,
      start,
      end,
      rows: Object.freeze(rows),
      revision: this.#revision,
      invalidationEpoch: this.#invalidationEpoch,
      invalidationReason: this.#invalidationReason,
    });
  }
}

export type VirtualListSceneFactory<Item> = (window: VirtualListWindow<Item>) => SceneSnapshot;

/**
 * Lower a materialized virtual-list window through the same scene admission,
 * layout, interaction, Unicode, and CellFrame pipeline as every other scene.
 */
export function renderVirtualList<Item>(
  list: VirtualList<Item>,
  createScene: VirtualListSceneFactory<Item>,
  options: SceneRenderOptions,
): ContractResult<SceneRenderResult> {
  const window = list.materialize();
  if (!window.ok) return window;
  try {
    return renderScene(createScene(window.value), options);
  } catch (cause: unknown) {
    return virtualListFailure(cause, "a complete scene snapshot from the materialized window");
  }
}

function validateSource<Item>(source: VirtualListDataSource<Item>): void {
  if (
    !Number.isSafeInteger(source.count) ||
    source.count < 0 ||
    source.count > MAX_VIRTUAL_LIST_ITEMS
  ) {
    throw new VirtualListInputError(`source count must be between 0 and ${MAX_VIRTUAL_LIST_ITEMS}`);
  }
  if (typeof source.getKey !== "function" || typeof source.getItem !== "function") {
    throw new VirtualListInputError("source must provide getKey and getItem functions");
  }
}

function validateViewport(viewport: VirtualListViewport): void {
  if (!isSafeInteger(viewport.columns) || viewport.columns < 1 || viewport.columns > 32_768) {
    throw new VirtualListInputError("viewport columns must be between 1 and 32768");
  }
  if (!isSafeInteger(viewport.rows) || viewport.rows < 1 || viewport.rows > 32_768) {
    throw new VirtualListInputError("viewport rows must be between 1 and 32768");
  }
}

function validateOverscan(value: number): void {
  if (!isSafeInteger(value) || value < 0 || value > MAX_VIRTUAL_LIST_OVERSCAN) {
    throw new VirtualListInputError(
      `overscan must be between 0 and ${MAX_VIRTUAL_LIST_OVERSCAN} logical rows`,
    );
  }
}

function validateRowHeight(value: number): void {
  if (!isSafeInteger(value) || value < 1 || value > MAX_VIRTUAL_LIST_ROW_HEIGHT) {
    throw new VirtualListInputError(
      `rowHeight must be between 1 and ${MAX_VIRTUAL_LIST_ROW_HEIGHT} terminal cells`,
    );
  }
}

function validateMaterializedCapacity(
  viewportRows: number,
  rowHeight: number,
  overscan: number,
): void {
  const visibleCount = Math.max(1, Math.ceil(viewportRows / rowHeight));
  if (visibleCount + overscan * 2 > MAX_VIRTUAL_LIST_MATERIALIZED_ROWS) {
    throw new VirtualListInputError(
      `viewport plus overscan must not exceed ${MAX_VIRTUAL_LIST_MATERIALIZED_ROWS} rows`,
    );
  }
}

function validateKey(key: string, index: number): void {
  if (typeof key !== "string" || key.length < 1 || key.length > MAX_VIRTUAL_LIST_KEY_LENGTH) {
    throw new VirtualListInputError(
      `source key at index ${index} must be 1..${MAX_VIRTUAL_LIST_KEY_LENGTH} characters`,
    );
  }
  for (let offset = 0; offset < key.length; offset += 1) {
    const code = key.charCodeAt(offset);
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) {
      throw new VirtualListInputError(`source key at index ${index} contains a control character`);
    }
  }
}

function freezeViewport(viewport: VirtualListViewport): VirtualListViewport {
  return Object.freeze({ columns: viewport.columns, rows: viewport.rows });
}

function clampOffset(offset: number, count: number, visibleCount: number): number {
  return Math.min(Math.max(0, offset), Math.max(0, count - visibleCount));
}

function checkedProduct(left: number, right: number, label: string): number {
  const product = left * right;
  if (!Number.isSafeInteger(product))
    throw new VirtualListInputError(`${label} exceeds safe integer range`);
  return product;
}

function boundedIncrement(value: bigint, label: string): bigint {
  if (value >= MAX_SAFE_REVISION)
    throw new VirtualListInputError(`${label} exhausted its revision range`);
  return value + 1n;
}

function isSafeInteger(value: number): boolean {
  return Number.isSafeInteger(value);
}

function virtualListInputFailure(expected: string, received: string): ContractResult<never> {
  return contractFailure({
    code: "SYTUI_BOUNDARY_MALFORMED_VALUE",
    class: "invalid-input",
    operation: "schema.validate",
    expected: [expected],
    received: [received],
    remedy: "send a bounded virtual-list value and retry",
    context: contractErrorContext({
      contractId: SYTUI_CORE_CONTRACT_ID,
      contractRevision: SYTUI_CORE_REVISION,
    }),
  });
}

function virtualListFailure(cause: unknown, expected: string): ContractResult<never> {
  return contractFailure({
    code: "SYTUI_SCHEMA_VALIDATION_FAILED",
    class: "invalid-input",
    operation: "schema.validate",
    expected: [expected],
    received: [cause instanceof Error ? `<${cause.name}>` : "<unknown>"],
    remedy: "repair the virtual-list source or scene factory and retry",
    context: contractErrorContext({
      contractId: SYTUI_CORE_CONTRACT_ID,
      contractRevision: SYTUI_CORE_REVISION,
    }),
  });
}
