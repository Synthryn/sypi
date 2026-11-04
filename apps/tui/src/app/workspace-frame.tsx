/** @jsxImportSource @sytui/react */
import { NativeElement, Stack, Text, useRenderContext, useSyncExternalStore } from "@sytui/react";
import type { AppSource, UIElement, UIViewport } from "sytui";
import type { ReactElement, ReactNode } from "react";
import { HOST_CHROME_STYLE } from "../presentation/host-chrome.ts";
import {
  createReactBridge,
  createRootServices,
  EmbeddedSource,
  RootServicesProvider,
  type EmbeddableSource,
} from "../presentation/react-bridge.tsx";

/** One native surface layered over the workspace chrome. */
export interface WorkspaceFrameSlot {
  readonly key: string;
  readonly source: EmbeddableSource;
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
        <EmbeddedSource key={slot.key} source={slot.source} viewport={size} />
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
 * Bind the frame to a workspace. `Frame` belongs in the application's React root, whose source
 * must pass the resolved tree to `observe`. `bridge` renders the same frame in a private root
 * for hosts that still consume a native source.
 */
export function createWorkspaceFrame(
  model: WorkspaceFrameModel,
  observe: (tree: UIElement) => void,
) {
  const services = createRootServices();
  const Frame = ({ viewport }: { viewport?: UIViewport }): ReactElement => (
    <RootServicesProvider services={services}>
      <WorkspaceFrame model={model} viewport={viewport} />
    </RootServicesProvider>
  );
  return {
    Frame,
    /** Pass these to the root's `resolveRootSource` so the frame's views render per host frame. */
    services,
    bridge(): AppSource<null> {
      // A fresh element re-renders the frame before every host frame.
      return createReactBridge(() => <WorkspaceFrame model={model} />, observe, services);
    },
  };
}
