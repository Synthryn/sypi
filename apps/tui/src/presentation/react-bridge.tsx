/** @jsxImportSource @sytui/react */
import {
  createRoot,
  NativeElement,
  NativeSource,
  useRenderContext,
  useSyncExternalStore,
  type ReactRoot,
} from "@sytui/react";
import { resolveViewportTree } from "@sytui/jsx";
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

const FALLBACK_VIEWPORT: UIViewport = { columns: 80, rows: 24 };
const MAX_SETTLE_PASSES = 8;

/**
 * What a React root's views share with whoever hands the root to a host. Views render when the
 * host asks for a frame, against that frame's context, so measurements they read are current; and
 * they see the resolved tree, which is the only place their controls' scene node ids appear.
 */
export interface RootServices {
  /** A view's state changed: ask the host for a frame. */
  requestFrame(): void;
  /** The host is rendering a frame: views render now, against this frame's context. */
  beginFrame(): void;
  onFrameRequest(listener: () => void): () => void;
  subscribeFrames(listener: () => void): () => void;
  frame(): number;
  observeTree(observe: (tree: UIElement) => void): () => void;
  notifyTree(tree: UIElement): void;
}

export function createRootServices(): RootServices {
  const requests = new Set<() => void>();
  const frames = new Set<() => void>();
  const observers = new Set<(tree: UIElement) => void>();
  let frame = 0;
  return {
    requestFrame() {
      for (const listener of requests) listener();
    },
    beginFrame() {
      frame++;
      for (const listener of frames) listener();
    },
    onFrameRequest(listener) {
      requests.add(listener);
      return () => {
        requests.delete(listener);
      };
    },
    subscribeFrames(listener) {
      frames.add(listener);
      return () => {
        frames.delete(listener);
      };
    },
    frame: () => frame,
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
 * Resolve a React root's viewport factories once, then let `observe` see exactly the tree the
 * host receives. Resolving here keeps later discovery from evaluating the native surfaces twice.
 */
export function resolveRootSource(
  root: Pick<ReactRoot, "source" | "flush">,
  observe: (tree: UIElement) => void,
  prepare?: () => void,
  services: RootServices = createRootServices(),
): AppSource<null> {
  const source = root.source;
  let rendering = false;
  // React asked for a frame while this one was settling.
  let signalled = false;
  return {
    getSnapshot: () => source.getSnapshot(),
    subscribe: (listener) => {
      // Commits made while settling this frame are already in the tree it returns; asking the
      // host for another frame would make every frame schedule the next one and starve input.
      const unsubscribeRoot = source.subscribe(() => {
        if (rendering) signalled = true;
        else listener();
      });
      const unsubscribeRequests = services.onFrameRequest(listener);
      return () => {
        unsubscribeRoot();
        unsubscribeRequests();
      };
    },
    render: (state, context) => {
      const outer = rendering;
      rendering = true;
      try {
        // Adopt the host's context first, so components read this frame's measurements.
        source.render(state, context);
        prepare?.();
        services.beginFrame();
        // Settle scheduled updates so the frame, its guards and the native surfaces agree. A flush
        // leaves behind the task React scheduled while committing, and React schedules nothing
        // else until that task has run, so a flush that scheduled work is followed by another
        // until one schedules none. Otherwise the next change would wake no frame.
        let element = source.render(state, context);
        for (let pass = 0; pass < MAX_SETTLE_PASSES; pass++) {
          root.flush();
          element = source.render(state, context);
          signalled = false;
          root.flush();
          if (!signalled) break;
        }
        const tree = resolveViewportTree(element, {
          viewport: context?.viewport ?? FALLBACK_VIEWPORT,
        });
        // React has settled: what observers change from here on is not in this tree.
        rendering = outer;
        services.notifyTree(tree);
        observe(tree);
        return tree;
      } finally {
        rendering = outer;
      }
    },
    dispose: () => source.dispose(),
  };
}

/**
 * A native source over a private React root, for hosts and tests that still consume a native
 * source. `element` supplies a fresh element before every host frame, so it can read live state.
 */
export function createReactBridge(
  element: () => ReactNode,
  observe: (tree: UIElement) => void = () => undefined,
  services: RootServices = createRootServices(),
): AppSource<null> {
  const root = createRoot();
  const source = resolveRootSource(
    root,
    observe,
    () => root.render(<RootServicesProvider services={services}>{element()}</RootServicesProvider>),
    services,
  );
  return {
    ...source,
    dispose(): void {
      source.dispose();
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
  function View({ viewport }: { readonly viewport?: UIViewport | undefined }): ReactNode {
    const services = useContext(RootServicesContext);
    // Views render when the host asks for a frame, never on their own: a render outside a frame
    // would read the previous frame's measurements and consume queued scrolls against them.
    useSyncExternalStore(
      (listener) => services?.subscribeFrames(listener) ?? (() => undefined),
      () => services?.frame() ?? 0,
    );
    useEffect(() => source.subscribe(() => services?.requestFrame()), [services]);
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
  const bridge = createReactBridge(() => <Framed />);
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
