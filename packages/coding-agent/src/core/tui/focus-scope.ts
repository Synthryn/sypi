import {
  isFocusable,
  type CancelClaim,
  type Component,
  type PointerPolicy,
  type RenderContext,
  type TuiInputEvent,
  type TuiInputLayer,
} from "@synthryn/sypi-tui";
import type { ComponentOwnership } from "./interaction.ts";

const KEY_TAB = "\t";
const KEY_BACKTAB = "\u001b[Z";

function pointerPolicyRank(policy: PointerPolicy | undefined): number {
  if (policy === "full") return 2;
  if (policy === "click-only") return 1;
  return policy === "none" ? 0 : -1;
}

export interface FocusScopeRenderState {
  readonly index: number;
  readonly active: boolean;
  readonly focused: boolean;
}

export type FocusScopeRenderHook = (
  child: Component,
  state: FocusScopeRenderState,
  width: number,
  context?: RenderContext,
) => string[];

export interface FocusScopeOptions {
  readonly childOwnership: ComponentOwnership;
  readonly initialFocus?: number;
  readonly onActiveChange?: (index: number, child: Component) => void;
  readonly renderActive?: FocusScopeRenderHook;
  readonly renderInactive?: FocusScopeRenderHook;
}

/** Ordered keyboard focus trap for a group of rendered child components. */
export class FocusScope implements Component {
  private readonly children: readonly Component[];
  private readonly options: FocusScopeOptions;
  private active = -1;
  private hasFocus = false;
  private disposed = false;
  private renderedChildIndices: readonly number[] | undefined;
  private readonly scopedInputLayer: TuiInputLayer;
  private readonly inactiveCancelClaim: CancelClaim = {
    rung: "focused-layer",
    isActive: () => false,
    settle: () => {},
  };

  constructor(children: readonly Component[], options: FocusScopeOptions) {
    this.children = [...children];
    this.options = options;
    this.active = this.normalizeIndex(options.initialFocus ?? 0);
    const scopedInputLayer: TuiInputLayer = {
      pointerPolicy: "none",
      handleInput: (event): void => this.handleTuiInput(event),
    };
    Object.defineProperties(scopedInputLayer, {
      pointerPolicy: {
        enumerable: true,
        get: (): PointerPolicy => this.renderedPointerPolicy() ?? "none",
      },
      wantsKeyRelease: {
        enumerable: true,
        get: (): boolean | undefined => this.wantsKeyRelease,
      },
      directPointer: {
        enumerable: true,
        get: (): boolean | undefined => this.activeInputLayer?.directPointer,
      },
    });
    this.scopedInputLayer = scopedInputLayer;
    this.syncFocusableChildren();
  }

  get activeIndex(): number {
    return this.active;
  }

  get activeChild(): Component | undefined {
    return this.children[this.active];
  }

  get focused(): boolean {
    return this.hasFocus;
  }

  set focused(focused: boolean) {
    const next = !this.disposed && focused;
    if (next === this.hasFocus) return;
    this.hasFocus = next;
    this.syncFocusableChildren();
  }

  get inputLayer(): TuiInputLayer | undefined {
    return this.activeInputLayer === undefined ? undefined : this.scopedInputLayer;
  }

  get pointerPolicy(): PointerPolicy | undefined {
    return this.renderedPointerPolicy();
  }

  get cancelClaim(): CancelClaim {
    return this.activeChild?.cancelClaim ?? this.inactiveCancelClaim;
  }

  get wantsKeyRelease(): boolean | undefined {
    return this.activeInputLayer?.wantsKeyRelease ?? this.activeChild?.wantsKeyRelease;
  }

  setActive(index: number): boolean {
    if (this.disposed) return false;
    const next = this.normalizeIndex(index);
    if (next === this.active) return false;
    this.active = next;
    this.syncFocusableChildren();
    const child = this.activeChild;
    if (child !== undefined) this.options.onActiveChange?.(next, child);
    return true;
  }

  focusNext(): boolean {
    if (this.children.length < 2 || this.disposed) return false;
    return this.setActive((this.active + 1) % this.children.length);
  }

  focusPrevious(): boolean {
    if (this.children.length < 2 || this.disposed) return false;
    return this.setActive((this.active + this.children.length - 1) % this.children.length);
  }

  render(width: number, context?: RenderContext): string[] {
    const available = Number.isFinite(width) ? Math.max(1, Math.floor(width)) : 1;
    const lines: string[] = [];
    const renderedChildIndices: number[] = [];
    this.children.forEach((child, index) => {
      renderedChildIndices.push(index);
      const active = index === this.active;
      const state: FocusScopeRenderState = {
        index,
        active,
        focused: active && this.hasFocus,
      };
      const offsetContext = context?.offset(lines.length);
      const childContext =
        offsetContext === undefined ? undefined : this.focusContext(index, offsetContext);
      const hook = active ? this.options.renderActive : this.options.renderInactive;
      lines.push(
        ...(hook?.(child, state, available, childContext) ?? child.render(available, childContext)),
      );
    });
    this.renderedChildIndices = renderedChildIndices;
    return lines;
  }

  renderViewport(width: number, rows: number, context?: RenderContext): string[] {
    const available = Number.isFinite(width) ? Math.max(1, Math.floor(width)) : 1;
    const budget = Number.isFinite(rows) ? Math.max(0, Math.floor(rows)) : 0;
    const lines: string[] = [];
    const renderedChildIndices: number[] = [];
    this.children.forEach((child, index) => {
      if (lines.length >= budget) return;
      renderedChildIndices.push(index);
      const active = index === this.active;
      const state: FocusScopeRenderState = {
        index,
        active,
        focused: active && this.hasFocus,
      };
      const offsetContext = context?.offset(lines.length);
      const childContext =
        offsetContext === undefined ? undefined : this.focusContext(index, offsetContext);
      const hook = active ? this.options.renderActive : this.options.renderInactive;
      const childLines =
        hook?.(child, state, available, childContext) ??
        child.renderViewport?.(available, budget - lines.length, childContext) ??
        child.render(available, childContext);
      lines.push(...childLines.slice(0, Math.max(0, budget - lines.length)));
    });
    this.renderedChildIndices = renderedChildIndices;
    return lines;
  }

  handleInput(data: string): void {
    this.handleKey(data);
  }

  invalidate(): void {
    for (const child of new Set(this.children)) child.invalidate();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.hasFocus = false;
    this.renderedChildIndices = [];
    this.syncFocusableChildren();
    if (this.options.childOwnership !== "owned") return;
    for (const child of new Set(this.children)) child.dispose?.();
  }

  private get activeInputLayer(): TuiInputLayer | undefined {
    return this.activeChild?.inputLayer;
  }

  private renderedPointerPolicy(): PointerPolicy | undefined {
    const indices = this.renderedChildIndices ?? (this.active < 0 ? [] : [this.active]);
    let strongest: PointerPolicy | undefined;
    for (const index of indices) {
      const child = this.children[index];
      const policy = child?.inputLayer?.pointerPolicy ?? child?.pointerPolicy;
      if (pointerPolicyRank(policy) > pointerPolicyRank(strongest)) strongest = policy;
    }
    return strongest;
  }

  private handleTuiInput(event: TuiInputEvent): void {
    if (event.type === "key") {
      this.handleKey(event.data);
      return;
    }
    this.activeInputLayer?.handleInput(event);
  }

  private handleKey(data: string): void {
    if (this.disposed) return;
    if (data === KEY_TAB) {
      this.focusNext();
      return;
    }
    if (data === KEY_BACKTAB) {
      this.focusPrevious();
      return;
    }
    const child = this.activeChild;
    const layer = child?.inputLayer;
    if (layer !== undefined) {
      layer.handleInput({ type: "key", data });
      return;
    }
    child?.handleInput?.(data);
  }

  private normalizeIndex(index: number): number {
    if (this.children.length === 0) return -1;
    if (!Number.isFinite(index)) return 0;
    return Math.min(Math.max(0, Math.trunc(index)), this.children.length - 1);
  }

  private syncFocusableChildren(): void {
    const active = this.activeChild;
    for (const child of new Set(this.children)) {
      if (isFocusable(child)) child.focused = this.hasFocus && child === active;
    }
  }

  private focusContext(index: number, context: RenderContext): RenderContext {
    return {
      publish: (region): void => {
        context.publish({
          ...region,
          handlePointer: (intent): void => {
            if (intent.kind !== "dismiss" && intent.copyMode !== true) this.setActive(index);
            region.handlePointer(intent);
          },
        });
      },
      offset: (rows, columns = 0): RenderContext =>
        this.focusContext(index, context.offset(rows, columns)),
      ...(context.setBounds === undefined
        ? {}
        : {
            setBounds: (bounds, anchor): void => context.setBounds?.(bounds, anchor),
          }),
    };
  }
}
