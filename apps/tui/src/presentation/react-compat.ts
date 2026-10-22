import { createRoot } from "@sytui/react";
import type { ReactNode } from "react";
import { createAppSource, type UIViewport } from "sytui";
import { createElement, resolveViewportTree, type UIElement } from "@sytui/jsx";

/** Only the legacy workspace embedding owns this viewport/source boundary. */
export function createEmbeddedReactSource(render: (viewport: UIViewport) => ReactNode) {
  const root = createRoot();
  const source = createAppSource({
    initialState: null,
    render: (_state, context) => {
      root.render(render(context?.viewport ?? { columns: 80, rows: 24 }));
      root.flush();
      const element = resolveViewportTree(root.source.render(null, context), {
        viewport: context?.viewport ?? { columns: 80, rows: 24 },
      });
      return element.kind === "fragment" && element.children.length === 1
        ? (element.children[0] ?? element)
        : element;
    },
  });
  return {
    source,
    dispose(): void {
      source.dispose();
      root.unmount();
    },
  };
}

/** Stateless layout slots keep legacy workspace destinations outside React ownership. */
export function renderReactLayout(
  layout: ReactNode,
  slots: Readonly<Record<string, UIElement>>,
): UIElement {
  const root = createRoot();
  try {
    root.render(layout);
    root.flush();
    function fill(element: UIElement): UIElement {
      const slot = typeof element.props["id"] === "string" ? slots[element.props["id"]] : undefined;
      if (slot) return slot;
      if (element.children.length === 0) return element;
      const children = element.children.map(fill);
      // Rebuilding untouched catalogue nodes drops native viewport/controller metadata.
      if (children.every((child, index) => child === element.children[index])) return element;
      return createElement(element.kind, element.props, children, element.key);
    }
    const element = root.snapshot.element;
    return fill(
      element.kind === "fragment" && element.children.length === 1
        ? (element.children[0] ?? element)
        : element,
    );
  } finally {
    root.unmount();
  }
}
