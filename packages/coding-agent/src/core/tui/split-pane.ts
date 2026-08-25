import type {
  CancelClaim,
  Component,
  PointerIntent,
  PointerPolicy,
  RenderContext,
  TuiInputEvent,
  TuiInputLayer,
} from "@synthryn/sypi-tui";
import { fitLine, padTo } from "./layout.ts";

export type SplitPaneOwnership = "owned" | "borrowed";

export type SplitPaneConstraint =
  | { readonly kind: "fixed"; readonly columns: number }
  | { readonly kind: "minimum"; readonly columns: number; readonly grow?: number }
  | { readonly kind: "fraction"; readonly fraction: number; readonly minimum?: number };

export interface SplitPaneChild {
  readonly component: Component;
  readonly size?: SplitPaneConstraint;
  readonly ownership?: SplitPaneOwnership;
  readonly onFocusChange?: (focused: boolean) => void;
}

export type SplitPaneChildren = readonly [SplitPaneChild, SplitPaneChild, ...SplitPaneChild[]];

export type SplitPaneNarrowMode = "stack" | "active";
export type SplitPaneLayoutMode = "split" | "stack" | "active";

export interface SplitPaneOptions {
  readonly breakpoint?: number;
  readonly gap?: number;
  readonly narrowMode?: SplitPaneNarrowMode;
  readonly activePane?: number;
  readonly onActivePaneChange?: (active: number, previous: number) => void;
}

export interface SplitPaneComponent extends Component {
  readonly activePaneIndex: number;
  readonly cancelClaim: CancelClaim;
  readonly inputLayer: TuiInputLayer;
  readonly pointerPolicy: PointerPolicy;
  readonly wantsKeyRelease: boolean;
  setActivePane(index: number): boolean;
  focusNext(): number;
  focusPrevious(): number;
  layoutMode(width: number, rows?: number): SplitPaneLayoutMode;
  renderViewport(width: number, rows: number, context?: RenderContext): string[];
  dispose(): void;
}

const DEFAULT_BREAKPOINT = 60;
const DEFAULT_GAP = 1;

function extent(value: number, fallback: number, minimum: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.max(minimum, Math.floor(value));
}

function paneMinimum(constraint: SplitPaneConstraint | undefined): number {
  if (constraint === undefined) return 1;
  if (constraint.kind === "fraction") return extent(constraint.minimum ?? 1, 1, 1);
  return extent(constraint.columns, 1, 1);
}

function paneWeight(constraint: SplitPaneConstraint | undefined): number {
  if (constraint?.kind === "fixed") return 0;
  if (constraint?.kind === "fraction") {
    return Number.isFinite(constraint.fraction) && constraint.fraction > 0
      ? constraint.fraction
      : 1;
  }
  const grow = constraint?.grow ?? 1;
  return Number.isFinite(grow) && grow > 0 ? grow : 0;
}

function weightedRemainder(total: number, weights: readonly number[]): number[] {
  const shares = weights.map(() => 0);
  const weightTotal = weights.reduce((sum, weight) => sum + weight, 0);
  if (total <= 0 || weightTotal <= 0) return shares;
  const raw = weights.map((weight) => (total * weight) / weightTotal);
  let assigned = 0;
  for (let index = 0; index < raw.length; index += 1) {
    const share = Math.floor(raw[index] ?? 0);
    shares[index] = share;
    assigned += share;
  }
  const order = raw
    .map((share, index) => ({ index, remainder: share - Math.floor(share) }))
    .toSorted((left, right) => right.remainder - left.remainder || left.index - right.index);
  for (let index = 0; index < total - assigned; index += 1) {
    const target = order[index % order.length];
    if (target !== undefined) shares[target.index] = (shares[target.index] ?? 0) + 1;
  }
  return shares;
}

function splitWidths(
  panes: SplitPaneChildren,
  width: number,
  gap: number,
): readonly number[] | undefined {
  const minimums = panes.map((pane) => paneMinimum(pane.size));
  const gapColumns = gap * (panes.length - 1);
  const minimumColumns = minimums.reduce((sum, minimum) => sum + minimum, gapColumns);
  if (minimumColumns > width) return undefined;
  const extra = weightedRemainder(
    width - minimumColumns,
    panes.map((pane) => paneWeight(pane.size)),
  );
  return minimums.map((minimum, index) => minimum + (extra[index] ?? 0));
}

function focusIntent(intent: PointerIntent): boolean {
  return intent.kind !== "dismiss" && intent.copyMode !== true;
}

function inputPolicy(component: Component): PointerPolicy {
  return component.inputLayer?.pointerPolicy ?? component.pointerPolicy ?? "none";
}

function pointerPolicyRank(policy: PointerPolicy): number {
  if (policy === "full") return 2;
  if (policy === "click-only") return 1;
  return 0;
}

function renderChild(
  component: Component,
  width: number,
  rows: number | undefined,
  context: RenderContext | undefined,
): string[] {
  const lines =
    rows === undefined || component.renderViewport === undefined
      ? component.render(width, context)
      : component.renderViewport(width, rows, context);
  const visible = rows === undefined ? lines : lines.slice(0, rows);
  return visible.map((line) => fitLine(line, width));
}

class ResponsiveSplitPane implements SplitPaneComponent {
  readonly #panes: SplitPaneChildren;
  readonly #breakpoint: number;
  readonly #gap: number;
  readonly #narrowMode: SplitPaneNarrowMode;
  readonly #onActivePaneChange: SplitPaneOptions["onActivePaneChange"];
  readonly #cancelClaim: CancelClaim;
  readonly #inputLayer: TuiInputLayer;
  #activePaneIndex: number;
  #renderedPaneIndices: readonly number[] | undefined;
  #disposed = false;

  constructor(panes: SplitPaneChildren, options: SplitPaneOptions) {
    this.#panes = panes;
    this.#breakpoint = extent(options.breakpoint ?? DEFAULT_BREAKPOINT, DEFAULT_BREAKPOINT, 1);
    this.#gap = extent(options.gap ?? DEFAULT_GAP, DEFAULT_GAP, 0);
    this.#narrowMode = options.narrowMode ?? "stack";
    this.#onActivePaneChange = options.onActivePaneChange;
    this.#activePaneIndex = this.clampPane(options.activePane ?? 0);
    const activeComponent = (): Component => this.activeComponent();
    const renderedPointerPolicy = (): PointerPolicy => this.renderedPointerPolicy();
    this.#cancelClaim = {
      get rung() {
        return activeComponent().cancelClaim?.rung ?? "focused-layer";
      },
      isActive: (): boolean => activeComponent().cancelClaim?.isActive() ?? false,
      settle: (gesture): void => activeComponent().cancelClaim?.settle(gesture),
    };
    this.#inputLayer = {
      get pointerPolicy(): PointerPolicy {
        return renderedPointerPolicy();
      },
      get wantsKeyRelease(): boolean {
        const component = activeComponent();
        return component.inputLayer?.wantsKeyRelease ?? component.wantsKeyRelease ?? false;
      },
      get directPointer(): boolean {
        return activeComponent().inputLayer?.directPointer ?? false;
      },
      handleInput: (event: TuiInputEvent): void => this.routeInput(event),
    };
    for (let index = 0; index < panes.length; index += 1) {
      panes[index]?.onFocusChange?.(index === this.#activePaneIndex);
    }
  }

  get activePaneIndex(): number {
    return this.#activePaneIndex;
  }

  get cancelClaim(): CancelClaim {
    return this.#cancelClaim;
  }

  get inputLayer(): TuiInputLayer {
    return this.#inputLayer;
  }

  get pointerPolicy(): PointerPolicy {
    return this.renderedPointerPolicy();
  }

  get wantsKeyRelease(): boolean {
    const component = this.activeComponent();
    return component.inputLayer?.wantsKeyRelease ?? component.wantsKeyRelease ?? false;
  }

  setActivePane(index: number): boolean {
    const next = this.clampPane(index);
    const previous = this.#activePaneIndex;
    if (next === previous) return false;
    this.#activePaneIndex = next;
    this.#panes[previous]?.onFocusChange?.(false);
    this.#panes[next]?.onFocusChange?.(true);
    this.#panes[previous]?.component.invalidate();
    this.#panes[next]?.component.invalidate();
    this.#onActivePaneChange?.(next, previous);
    return true;
  }

  focusNext(): number {
    this.setActivePane((this.#activePaneIndex + 1) % this.#panes.length);
    return this.#activePaneIndex;
  }

  focusPrevious(): number {
    this.setActivePane((this.#activePaneIndex - 1 + this.#panes.length) % this.#panes.length);
    return this.#activePaneIndex;
  }

  layoutMode(rawWidth: number, rawRows?: number): SplitPaneLayoutMode {
    const width = extent(rawWidth, 1, 1);
    if (width >= this.#breakpoint && splitWidths(this.#panes, width, this.#gap) !== undefined) {
      return "split";
    }
    if (this.#narrowMode === "active") return "active";
    if (rawRows !== undefined && extent(rawRows, 0, 0) < this.#panes.length) return "active";
    return "stack";
  }

  render(rawWidth: number, context?: RenderContext): string[] {
    const width = extent(rawWidth, 1, 1);
    return this.renderLayout(width, undefined, context);
  }

  renderViewport(rawWidth: number, rawRows: number, context?: RenderContext): string[] {
    const width = extent(rawWidth, 1, 1);
    const rows = extent(rawRows, 0, 0);
    if (rows === 0) {
      this.#renderedPaneIndices = [];
      return [];
    }
    return this.renderLayout(width, rows, context).slice(0, rows);
  }

  handleInput(data: string): void {
    this.routeInput({ type: "key", data });
  }

  invalidate(): void {
    for (const pane of this.#panes) pane.component.invalidate();
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#renderedPaneIndices = [];
    const disposed = new Set<Component>();
    const failures: unknown[] = [];
    for (const pane of this.#panes) {
      const component = pane.component;
      if (
        pane.ownership !== "owned" ||
        component.dispose === undefined ||
        disposed.has(component)
      ) {
        continue;
      }
      disposed.add(component);
      try {
        component.dispose();
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length > 0) {
      throw new AggregateError(failures, "one or more split-pane children failed to dispose");
    }
  }

  private activeComponent(): Component {
    return this.#panes[this.#activePaneIndex]?.component ?? this.#panes[0].component;
  }

  private renderedPointerPolicy(): PointerPolicy {
    const indices = this.#renderedPaneIndices ?? [this.#activePaneIndex];
    let strongest: PointerPolicy = "none";
    for (const index of indices) {
      const component = this.#panes[index]?.component;
      if (component === undefined) continue;
      const policy = inputPolicy(component);
      if (pointerPolicyRank(policy) > pointerPolicyRank(strongest)) strongest = policy;
    }
    return strongest;
  }

  private clampPane(index: number): number {
    const normalized = Number.isFinite(index) ? Math.floor(index) : 0;
    return Math.max(0, Math.min(normalized, this.#panes.length - 1));
  }

  private routeInput(event: TuiInputEvent): void {
    if (event.type === "key") {
      if (event.data === "\t") {
        this.focusNext();
        return;
      }
      if (event.data === "\u001b[Z") {
        this.focusPrevious();
        return;
      }
    }
    const component = this.activeComponent();
    if (component.inputLayer !== undefined) {
      component.inputLayer.handleInput(event);
    } else if (event.type === "key") {
      component.handleInput?.(event.data);
    }
  }

  private paneContext(
    context: RenderContext | undefined,
    paneIndex: number,
  ): RenderContext | undefined {
    if (context === undefined) return undefined;
    const wrap = (current: RenderContext): RenderContext => ({
      publish: (region): void => {
        current.publish({
          ...region,
          handlePointer: (intent): void => {
            if (focusIntent(intent)) this.setActivePane(paneIndex);
            region.handlePointer(intent);
          },
        });
      },
      offset: (rows, columns = 0): RenderContext => wrap(current.offset(rows, columns)),
      ...(current.setBounds === undefined
        ? {}
        : {
            setBounds: (bounds, anchor): void => current.setBounds?.(bounds, anchor),
          }),
    });
    return wrap(context);
  }

  private renderLayout(
    width: number,
    rows: number | undefined,
    context: RenderContext | undefined,
  ): string[] {
    const mode = this.layoutMode(width, rows);
    let rendered: string[];
    let renderedPaneIndices: readonly number[];
    if (mode === "split") {
      rendered = this.renderSplit(width, rows, context);
      renderedPaneIndices = this.#panes.map((_, index) => index);
    } else if (mode === "active") {
      rendered = renderChild(
        this.activeComponent(),
        width,
        rows,
        this.paneContext(context, this.#activePaneIndex),
      );
      renderedPaneIndices = [this.#activePaneIndex];
    } else {
      rendered = this.renderStack(width, rows, context);
      renderedPaneIndices = this.#panes.map((_, index) => index);
    }
    this.#renderedPaneIndices = renderedPaneIndices;
    return rendered;
  }

  private renderSplit(
    width: number,
    rows: number | undefined,
    context: RenderContext | undefined,
  ): string[] {
    const widths = splitWidths(this.#panes, width, this.#gap);
    if (widths === undefined) return this.renderStack(width, rows, context);
    let column = 0;
    const rendered = this.#panes.map((pane, index) => {
      const paneWidth = widths[index] ?? 1;
      const lines = renderChild(
        pane.component,
        paneWidth,
        rows,
        this.paneContext(context?.offset(0, column), index),
      );
      column += paneWidth + this.#gap;
      return lines;
    });
    const height = rendered.reduce((maximum, lines) => Math.max(maximum, lines.length), 0);
    const separator = " ".repeat(this.#gap);
    return Array.from({ length: height }, (_, row) =>
      fitLine(
        rendered
          .map((lines, index) => {
            const paneWidth = widths[index] ?? 1;
            const line = fitLine(lines[row] ?? "", paneWidth);
            return index === rendered.length - 1 ? line : padTo(line, paneWidth);
          })
          .join(separator),
        width,
      ),
    );
  }

  private renderStack(
    width: number,
    rows: number | undefined,
    context: RenderContext | undefined,
  ): string[] {
    const paneCount = this.#panes.length;
    const gap =
      rows === undefined || paneCount === 1
        ? this.#gap
        : Math.min(this.#gap, Math.floor(Math.max(0, rows - paneCount) / (paneCount - 1)));
    const availableRows =
      rows === undefined ? undefined : Math.max(0, rows - gap * (paneCount - 1));
    const baseRows =
      availableRows === undefined ? undefined : Math.floor(availableRows / paneCount);
    const extraRows = availableRows === undefined ? 0 : availableRows % paneCount;
    const extras = new Set<number>();
    for (let offset = 0; offset < extraRows; offset += 1) {
      extras.add((this.#activePaneIndex + offset) % paneCount);
    }
    const output: string[] = [];
    for (let index = 0; index < paneCount; index += 1) {
      const pane = this.#panes[index];
      if (pane === undefined) continue;
      const budget = baseRows === undefined ? undefined : baseRows + (extras.has(index) ? 1 : 0);
      const lines = renderChild(
        pane.component,
        width,
        budget,
        this.paneContext(context?.offset(output.length, 0), index),
      );
      output.push(...lines);
      if (index < paneCount - 1) output.push(...Array<string>(gap).fill(""));
    }
    return output;
  }
}

/** Compose two or more components into a responsive split or focused stack. */
export function splitPane(
  panes: SplitPaneChildren,
  options: SplitPaneOptions = {},
): SplitPaneComponent {
  return new ResponsiveSplitPane(panes, options);
}
