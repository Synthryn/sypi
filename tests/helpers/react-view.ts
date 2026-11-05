import { Button, createRoot, Stack, type ReactRoot } from "@sytui/react";
import { jsx } from "@sytui/react/jsx-runtime";
import {
  testRender,
  type ComponentTestRenderer,
  type ComponentTestReactRoot,
  type ComponentTestRendererOptions,
} from "@sytui/testing";
import { createElement, type ReactNode } from "react";
import type { EmbeddableView } from "../../apps/tui/src/presentation/react-bridge.tsx";
import { sypiTheme } from "../../apps/tui/src/presentation/theme.ts";

/**
 * Renders a React view in its own root, the way the application mounts it. `actions` are the
 * view's command handlers; the root owns them and the renderer dispatches through its registry.
 */
export function renderView(
  view: EmbeddableView,
  options: Omit<ComponentTestRendererOptions, "actionRegistry">,
): ComponentTestRenderer {
  return renderNode(createElement(view.Component, {}), options);
}

/** Renders any React element in a fresh root and returns the harness renderer over it. */
export function renderNode(
  element: ReactNode,
  options: Omit<ComponentTestRendererOptions, "actionRegistry">,
): ComponentTestRenderer {
  const { actions, ...rest } = options;
  const root = createRoot(actions ? { actions } : {});
  root.render(element);
  // The application always mounts with its own theme; its token classes resolve nowhere else.
  return testRender(root, { theme: sypiTheme(), ...rest, actionRegistry: root.actionRegistry });
}

/** A view with a trusted opener button above it, for views that restore focus to their invoker. */
export function withInvoker(
  view: EmbeddableView,
  invoker: { readonly id: string; readonly label: string; readonly commandId: string },
): EmbeddableView {
  return {
    Component: (props) =>
      jsx(Stack, {
        children: [jsx(Button, invoker, "invoker"), jsx(view.Component, { ...props }, "view")],
      }),
  };
}

type RootHost = {
  render(context?: unknown): unknown;
  subscribe(listener: () => void): () => void;
  dispose(): void;
};

function isRootHost(value: unknown): value is RootHost {
  return (
    typeof value === "object" &&
    value !== null &&
    "render" in value &&
    typeof value.render === "function" &&
    "subscribe" in value &&
    typeof value.subscribe === "function" &&
    "dispose" in value &&
    typeof value.dispose === "function"
  );
}

/**
 * A root a renderer observes without owning: disposing the renderer leaves the root mounted, so
 * the application that created it disposes it after every renderer has detached.
 */
export function borrowRoot(root: ReactRoot): ComponentTestReactRoot {
  const host: unknown = Reflect.get(root, Symbol.for("sytui.react.root-host"));
  if (!isRootHost(host)) throw new Error("not a @sytui/react root");
  return {
    actionRegistry: root.actionRegistry,
    [Symbol.for("sytui.react.root-host")]: {
      render: (context?: unknown) => host.render(context),
      subscribe: (listener: () => void) => host.subscribe(listener),
      dispose: () => {},
    },
  };
}
