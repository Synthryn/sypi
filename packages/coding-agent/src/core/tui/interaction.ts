import type { Component, RenderContext } from "@synthryn/sypi-tui";

export type ComponentOwnership = "owned" | "borrowed";

export interface ComponentRenderer {
  render(width: number, context?: RenderContext): string[];
  renderViewport(width: number, rows: number, context?: RenderContext): string[];
}

export interface ComponentComposition {
  readonly childOwnership: ComponentOwnership;
  readonly render?: (child: ComponentRenderer, width: number, context?: RenderContext) => string[];
  readonly renderViewport?: (
    child: ComponentRenderer,
    width: number,
    rows: number,
    context?: RenderContext,
  ) => string[];
}

function rendererFor(inner: Component): ComponentRenderer {
  return {
    render: (width, context): string[] => inner.render(width, context),
    renderViewport: (width, rows, context): string[] =>
      inner.renderViewport?.(width, rows, context) ?? inner.render(width, context),
  };
}

/** Compose component rendering while retaining the child's interaction and lifecycle contract. */
export function composeComponent(inner: Component, options: ComponentComposition): Component {
  const child = rendererFor(inner);
  const render = options.render;
  const renderViewport = options.renderViewport;
  const wrapped: Component = {
    render: (width, context): string[] =>
      render === undefined ? child.render(width, context) : render(child, width, context),
    invalidate: (): void => inner.invalidate(),
  };

  if (renderViewport !== undefined) {
    wrapped.renderViewport = (width, rows, context): string[] =>
      renderViewport(child, width, rows, context);
  } else if (inner.renderViewport !== undefined) {
    wrapped.renderViewport = (width, rows, context): string[] => {
      if (render === undefined) return child.renderViewport(width, rows, context);
      const viewportChild: ComponentRenderer = {
        render: (childWidth, childContext): string[] =>
          child.renderViewport(childWidth, rows, childContext),
        renderViewport: (childWidth, childRows, childContext): string[] =>
          child.renderViewport(childWidth, childRows, childContext),
      };
      return render(viewportChild, width, context);
    };
  }

  if (inner.handleInput !== undefined) {
    wrapped.handleInput = (data): void => inner.handleInput?.(data);
  }
  if (inner.cancelClaim !== undefined) {
    Object.defineProperty(wrapped, "cancelClaim", {
      enumerable: true,
      get: () => inner.cancelClaim,
    });
  }
  if (inner.inputLayer !== undefined) {
    Object.defineProperty(wrapped, "inputLayer", {
      enumerable: true,
      get: () => inner.inputLayer,
    });
  }
  if (inner.pointerPolicy !== undefined) {
    Object.defineProperty(wrapped, "pointerPolicy", {
      enumerable: true,
      get: () => inner.pointerPolicy,
    });
  }
  if (inner.wantsKeyRelease !== undefined) {
    Object.defineProperty(wrapped, "wantsKeyRelease", {
      enumerable: true,
      get: () => inner.wantsKeyRelease,
    });
  }

  if (options.childOwnership === "owned" && inner.dispose !== undefined) {
    let disposed = false;
    wrapped.dispose = (): void => {
      if (disposed) return;
      disposed = true;
      inner.dispose?.();
    };
  }

  return wrapped;
}
