/** @jsxImportSource @sytui/react */
import {
  createRoot,
  type ReactRoot,
  NativeElement,
  NativeSource,
  Stack,
  Text,
  useRenderContext,
  useSyncExternalStore,
} from "@sytui/react";
import { resolveViewportTree } from "@sytui/jsx";
import type { AppSource, UIElement, UIViewport } from "sytui";
import type { ReactElement, ReactNode } from "react";
import { HOST_CHROME_STYLE } from "../presentation/host-chrome.ts";

/** One native surface layered over the workspace chrome. */
export interface WorkspaceFrameSlot {
  readonly key: string;
  readonly source: AppSource<unknown>;
}

/** What the workspace frame reads from the workspace; it owns no state. */
export interface WorkspaceFrameModel {
  /** Notifies after every workspace state change. */
  readonly subscribe: (listener: () => void) => () => void;
  readonly getSnapshot: () => unknown;
  /** The approval view is marked with one reserved host-chrome row. */
  hostApproval(): boolean;
  /** The toolbar, navigation and the selected destination, laid out for `viewport`. */
  readonly renderChrome: (viewport: UIViewport) => ReactNode;
  /** Overlays and detached views in paint order; absent ones are omitted. */
  overlays(): readonly WorkspaceFrameSlot[];
  savedUsageActionError(): boolean;
}

const FALLBACK_VIEWPORT: UIViewport = { columns: 80, rows: 24 };

/** The workspace's top-level layout; its surfaces stay native until they move to React. */
function WorkspaceFrame({
  model,
  viewport,
}: {
  model: WorkspaceFrameModel;
  /** The rows and columns left for the workspace; defaults to the whole frame. */
  viewport?: UIViewport | undefined;
}): ReactElement {
  useSyncExternalStore(model.subscribe, model.getSnapshot);
  const context = useRenderContext();
  const size = viewport ?? context.viewport;
  return (
    <Stack className="col w-full h-full" direction="column" gap={0}>
      {/* One reserved host-chrome row marks the view; inheriting it inverted every line. */}
      {model.hostApproval() ? (
        <Text text=" SyPi · Host approval " style={HOST_CHROME_STYLE} />
      ) : null}
      {model.renderChrome(size)}
      {model.overlays().map((slot) => (
        <NativeSource key={slot.key} source={slot.source} viewport={size} />
      ))}
      {model.savedUsageActionError() ? (
        <Text text="Saved usage action failed; close and reopen to retry." />
      ) : null}
    </Stack>
  );
}

/** The plugin layout's host controls above the layout that replaces the main area. */
export function renderLayoutChrome(hostControls: UIElement, layout: ReactNode): ReactElement {
  return (
    <Stack direction="column" className="col w-full h-full">
      <NativeElement element={hostControls} />
      {layout}
    </Stack>
  );
}

/**
 * Resolve a React root's viewport factories once, then let `observe` see exactly the tree the
 * host receives. Resolving here keeps later discovery from evaluating the native surfaces twice.
 */
export function resolveRootSource(
  root: Pick<ReactRoot, "source" | "flush">,
  observe: (tree: UIElement) => void,
  prepare?: () => void,
): AppSource<null> {
  const source = root.source;
  return {
    getSnapshot: () => source.getSnapshot(),
    subscribe: (listener) => source.subscribe(listener),
    render: (state, context) => {
      prepare?.();
      // Settle scheduled updates so the frame, its guards and the native surfaces agree.
      root.flush();
      const resolved = resolveViewportTree(source.render(state, context), {
        viewport: context?.viewport ?? FALLBACK_VIEWPORT,
      });
      const tree =
        resolved.kind === "fragment" && resolved.children.length === 1
          ? (resolved.children[0] ?? resolved)
          : resolved;
      observe(tree);
      return tree;
    },
    dispose: () => source.dispose(),
  };
}

/**
 * Bind the frame to a workspace. `Frame` belongs in the application's React root, whose source
 * must pass the resolved tree to `observe`. `bridge` renders the same frame in a private root
 * for hosts that still consume a native source.
 */
export function createWorkspaceFrame(
  model: WorkspaceFrameModel,
  observe: (tree: UIElement) => void,
) {
  const Frame = ({ viewport }: { viewport?: UIViewport }): ReactElement => (
    <WorkspaceFrame model={model} viewport={viewport} />
  );
  return {
    Frame,
    bridge(): AppSource<null> {
      const root = createRoot();
      return resolveRootSource(
        root,
        observe,
        // A fresh element re-renders the frame before every host frame.
        () => root.render(<WorkspaceFrame model={model} />),
      );
    },
  };
}
