import { useRenderContext, useSyncExternalStore } from "@sytui/react";
import type { RenderContext, UIViewport } from "sytui";
import { memo, type ComponentType, type ReactNode } from "react";
import { createStateSource, type StateSource } from "./state-source.ts";
import { createPresentationStore } from "./react-store.ts";
import { RecordOrigins, type OriginRecorder } from "./origins.tsx";

/** A React view that fills the viewport its embedder gives it, or else the host's. */
export type ReactViewComponent = ComponentType<{ readonly viewport?: UIViewport | undefined }>;

/** Caller-owned controllers whose changes re-render the view that reads them. */
export type ViewControllers = Readonly<
  Record<string, { subscribe(listener: (snapshot: never) => void): () => void }>
>;

/** A state source whose view is a React component. */
export type ReactView<State> = StateSource<State> & { readonly Component: ReactViewComponent };

/** Anything an embedder can place in React as a destination or overlay. */
export type EmbeddableView = { readonly Component: ReactViewComponent };

/**
 * A state source plus its view as a component for the application's React root. The view
 * re-renders on every source or controller notification, including notifications without a new
 * snapshot, and reads the host's live render context.
 */
export function createReactView<State>(options: {
  readonly initialState: State;
  readonly render: (state: State, context: RenderContext) => ReactNode;
  readonly controllers?: ViewControllers;
  /** Learns the authored controls each render offers, for trusted-action origin checks. */
  readonly origins?: OriginRecorder;
}): ReactView<State> {
  const state = createStateSource({ initialState: options.initialState });
  const store = createPresentationStore();
  const unsubscribes = [
    state.subscribe(() => store.invalidate()),
    ...Object.values(options.controllers ?? {}).map((controller) =>
      controller.subscribe(() => store.invalidate()),
    ),
  ];
  function View({ viewport }: { readonly viewport?: UIViewport | undefined }): ReactNode {
    useSyncExternalStore(store.subscribe, store.getSnapshot);
    // The host's measured-scroll reader is read live from the latest frame's context.
    const host = useRenderContext<RenderContext>();
    options.origins?.begin();
    const content = options.render(state.getSnapshot(), viewport ? { ...host, viewport } : host);
    return options.origins ? <RecordOrigins recorder={options.origins}>{content}</RecordOrigins> : content;
  }
  const Framed = memo(
    View,
    (previous, next) =>
      previous.viewport?.columns === next.viewport?.columns &&
      previous.viewport?.rows === next.viewport?.rows,
  );
  return {
    ...state,
    subscribe: store.subscribe,
    Component: Framed as ReactViewComponent,
    dispose(): void {
      for (const unsubscribe of unsubscribes.splice(0)) unsubscribe();
      state.dispose();
      store.dispose();
    },
  };
}

/** Task controls a host supplies for a view to place beside its own. */
export type TaskControls = ReactNode;
