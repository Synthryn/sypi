/** @jsxImportSource @sytui/react */
import {
  createRoot,
  NativeElement,
  NativeSource,
  useRenderContext,
  useSyncExternalStore,
  type ReactRootResolvedObserver,
} from "@sytui/react";
import {
  createControllerSource,
  type AppSource,
  type SytuiAppSource,
  type SytuiControllerMap,
  type SytuiControllerSource,
  type RenderContext,
  type UIElement,
  type UIViewport,
} from "sytui";
import { createStateSource } from "./state-source.ts";
import {
  createContext,
  isValidElement,
  memo,
  useContext,
  useEffect,
  type ComponentType,
  type ReactElement,
  type ReactNode,
} from "react";

/**
 * What a React root's views share with whoever hands the root to a host: the resolved tree, which
 * is the only place their controls' scene node ids appear.
 */
export interface RootServices {
  observeTree(observe: (tree: UIElement) => void): () => void;
  notifyTree(tree: UIElement): void;
}

export function createRootServices(): RootServices {
  const observers = new Set<(tree: UIElement) => void>();
  return {
    observeTree(observe) {
      observers.add(observe);
      return () => {
        observers.delete(observe);
      };
    },
    notifyTree(tree) {
      for (const observe of observers) observe(tree);
    },
  };
}

const RootServicesContext = createContext<RootServices | undefined>(undefined);

/** Make `services` the ones every view below uses. */
export function RootServicesProvider({
  services,
  children,
}: {
  readonly services: RootServices;
  readonly children?: ReactNode;
}): ReactElement {
  return <RootServicesContext.Provider value={services}>{children}</RootServicesContext.Provider>;
}

/**
 * The `onResolved` observer for a React root: `observe` and the views below `services` see
 * exactly the tree the host receives, with every viewport factory already resolved.
 */
export function observeResolved(
  services: RootServices,
  observe: (tree: UIElement) => void,
): ReactRootResolvedObserver {
  return (tree) => {
    services.notifyTree(tree);
    observe(tree);
  };
}

/**
 * A native source over a private React root, for hosts and tests that still consume a native
 * source. `element` supplies a fresh element before every host frame, so it can read live state;
 * `refresh` runs with it so views re-render against that frame.
 */
export function createReactBridge(
  element: () => ReactNode,
  observe: (tree: UIElement) => void = () => undefined,
  services: RootServices = createRootServices(),
  refresh: () => void = () => undefined,
): AppSource<null> {
  const root = createRoot({ onResolved: observeResolved(services, observe) });
  const render = () => {
    root.render(<RootServicesProvider services={services}>{element()}</RootServicesProvider>);
    refresh();
  };
  const source = root.source;
  return {
    getSnapshot: () => source.getSnapshot(),
    subscribe: (listener) => source.subscribe(listener),
    render: (state, context) => {
      render();
      return source.render(state, context);
    },
    dispose(): void {
      root.unmount();
    },
  };
}

/** A React view that fills the viewport its embedder gives it, or else the host's. */
export type ReactViewComponent = ComponentType<{ readonly viewport?: UIViewport | undefined }>;

/** A controller source whose view is also a React component. */
export type ControlledReactViewSource = SytuiControllerSource<null> & {
  readonly Component: ReactViewComponent;
};

function reactView<State, Source extends AppSource<State>>(
  initialState: State,
  render: (state: State, context: RenderContext) => ReactNode,
  observe: ((tree: UIElement) => void) | undefined,
  wrap: (app: SytuiAppSource<State>) => Source,
) {
  // Every source notification re-renders the view, including notifications without a new
  // snapshot. The host's React root renders that work inside its next frame.
  let version = 0;
  const viewers = new Set<() => void>();
  const touch = () => {
    version++;
    for (const listener of viewers) listener();
  };
  let unsubscribeSource: (() => void) | undefined;
  function subscribeView(listener: () => void): () => void {
    viewers.add(listener);
    unsubscribeSource ??= source.subscribe(touch);
    return () => {
      viewers.delete(listener);
      if (viewers.size === 0) {
        unsubscribeSource?.();
        unsubscribeSource = undefined;
      }
    };
  }
  function View({ viewport }: { readonly viewport?: UIViewport | undefined }): ReactNode {
    const services = useContext(RootServicesContext);
    useSyncExternalStore(subscribeView, () => version);
    useEffect(() => (observe ? services?.observeTree(observe) : undefined), [services]);
    // The host's measured-scroll reader is read live from the latest frame's context.
    const host = useRenderContext<RenderContext>();
    return render(source.getSnapshot(), viewport ? { ...host, viewport } : host);
  }
  const Framed = memo(
    View,
    (previous, next) =>
      previous.viewport?.columns === next.viewport?.columns &&
      previous.viewport?.rows === next.viewport?.rows,
  );
  const bridge = createReactBridge(() => <Framed />, undefined, undefined, touch);
  const source = wrap(
    createStateSource({
      initialState,
      render: (_state, context) => bridge.render(null, context),
    }),
  );
  return {
    ...source,
    Component: Framed as ReactViewComponent,
    dispose(): void {
      source.dispose();
      bridge.dispose?.();
    },
  };
}

/**
 * An application source whose view is React, plus that view as a component so the application's
 * React root can embed it directly. The source renders the same view through a private root for
 * hosts and tests that still consume a native source. Every source notification asks the host
 * for a frame, including notifications without a new snapshot.
 */
export function createReactView<State>(options: {
  readonly initialState: State;
  readonly render: (state: State, context: RenderContext) => ReactNode;
  /** Sees the tree the host receives, which carries the scene ids of this view's controls. */
  readonly observe?: (tree: UIElement) => void;
}) {
  return reactView(options.initialState, options.render, options.observe, (app) => app);
}

/** As `createReactView`, and controller changes ask for a frame too. */
export function createControlledReactView<State>(options: {
  readonly initialState: State;
  readonly controllers: SytuiControllerMap;
  readonly render: (state: State, context: RenderContext) => ReactNode;
  readonly observe?: (tree: UIElement) => void;
}) {
  return reactView(options.initialState, options.render, options.observe, (app) =>
    createControllerSource({ controllers: options.controllers, source: app }),
  );
}

/** Place a caller-owned native element in React by identity, keeping its controllers. */
export function nativeSlot(element: UIElement | null | undefined): ReactNode {
  return element ? <NativeElement element={element} /> : null;
}

/** Task controls arrive from native hosts as elements and from React views as React elements. */
export type TaskControls = UIElement | ReactElement;

/** Place task controls from either origin in React. */
export function taskControls(content: TaskControls | null | undefined): ReactNode {
  if (!content) return null;
  return isValidElement(content) ? content : nativeSlot(content);
}

/** The element of a resolved tree with this authored id, with everything it holds. */
export function findElementById(tree: UIElement, id: string): UIElement | undefined {
  if (tree.props["id"] === id) return tree;
  for (const child of tree.children) {
    const found = findElementById(child, id);
    if (found) return found;
  }
  return undefined;
}

/** A source that is a React view when it can be, else native. */
export type EmbeddableSource = AppSource<unknown> & { readonly Component?: ReactViewComponent };

/** Embed a source in React: its component when it has one, otherwise through the native bridge. */
export function EmbeddedSource({
  source,
  viewport,
}: {
  readonly source: EmbeddableSource;
  readonly viewport?: UIViewport | undefined;
}): ReactElement {
  return source.Component ? (
    <source.Component viewport={viewport} />
  ) : (
    <NativeSource source={source} {...(viewport ? { viewport } : {})} />
  );
}
