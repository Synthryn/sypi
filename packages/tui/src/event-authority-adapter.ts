import type { CancelClaim } from "./cancel-resolver.ts";
import type { PointerPolicy, TuiInputEvent, TuiInputLayer } from "./input-authority.ts";
import type { RenderContext } from "./pointer-regions.ts";
import type { Component, Focusable } from "./tui.ts";

/** Options for adapting an existing component to TUI's single input authority. */
export interface TuiEventAuthorityAdapterOptions {
  /** Pointer policy when the wrapped component does not provide a typed input layer. */
  readonly pointerPolicy?: PointerPolicy;
  /** Allow raw pointer delivery when the wrapped component does not publish regions. */
  readonly directPointer?: boolean;
  /** Receives typed input for a legacy component. Takes precedence over its keyboard handler. */
  readonly handleInput?: (event: TuiInputEvent) => void;
}

/**
 * Adapts a list-shaped or arbitrary legacy component to one package-owned TUI
 * focus and input authority. It forwards each event once; overlay and Escape
 * ordering remain owned by TUI.
 */
export class TuiEventAuthorityAdapter implements Component, Focusable {
  private adapterFocused = false;
  readonly inputLayer: TuiInputLayer;
  readonly component: Component;
  private readonly options: TuiEventAuthorityAdapterOptions;

  constructor(component: Component, options: TuiEventAuthorityAdapterOptions = {}) {
    this.component = component;
    this.options = options;
    this.inputLayer = {
      get pointerPolicy() {
        return (
          options.pointerPolicy ??
          component.inputLayer?.pointerPolicy ??
          component.pointerPolicy ??
          "none"
        );
      },
      get wantsKeyRelease() {
        return component.inputLayer?.wantsKeyRelease ?? component.wantsKeyRelease;
      },
      directPointer: options.directPointer ?? component.inputLayer?.directPointer,
      handleInput: (event) => this.handleEvent(event),
    };
  }

  get focused(): boolean {
    return this.adapterFocused;
  }

  set focused(focused: boolean) {
    this.adapterFocused = focused;
    if ("focused" in this.component) (this.component as Component & Focusable).focused = focused;
  }

  get cancelClaim(): CancelClaim | undefined {
    return this.component.cancelClaim;
  }

  get wantsKeyRelease(): boolean | undefined {
    return this.component.wantsKeyRelease;
  }

  render(width: number, context?: RenderContext): string[] {
    return this.component.render(width, context);
  }

  renderViewport(width: number, rows: number, context?: RenderContext): string[] {
    return (
      this.component.renderViewport?.(width, rows, context) ?? this.component.render(width, context)
    );
  }

  invalidate(): void {
    this.component.invalidate();
  }

  dispose(): void {
    this.component.dispose?.();
  }

  private handleEvent(event: TuiInputEvent): void {
    if (this.options.handleInput !== undefined) {
      this.options.handleInput(event);
      return;
    }
    if (this.component.inputLayer !== undefined) {
      this.component.inputLayer.handleInput(event);
      return;
    }
    if (event.type === "key") this.component.handleInput?.(event.data);
  }
}

/** Create a component adapter for TUI's event and focus authority. */
export function adaptTuiEventAuthority(
  component: Component,
  options?: TuiEventAuthorityAdapterOptions,
): TuiEventAuthorityAdapter {
  return new TuiEventAuthorityAdapter(component, options);
}
