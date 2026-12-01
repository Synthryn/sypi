import type { FeatureContext } from "../feature.ts";
import { createMux } from "../multiplexers/service.ts";
import { createPaneHost, type PaneHost } from "./model.ts";
import { PaneArea, PaneTerminal, type PaneProps } from "./view.tsx";

/**
 * The host's terminal surface: programs on a pane next to the conversation, on SyTUI's terminal
 * surface. The `panes` slot draws the area; each `pane.<kind>` slot draws one program. A pane lives
 * while it is mounted, so closing it, switching session or `/cd` ends its process group. Packages
 * reach it only through the client-extension API, which names the kinds they declared.
 */
export function createTerminalSurface({ slots, actions, app, client, config }: FeatureContext): {
  readonly host: PaneHost;
  readonly dispose: () => void;
} {
  const host = createPaneHost({ app, config, actions, mux: createMux({ config }) });
  slots.declare("pane.", (props: PaneProps) => <PaneTerminal {...props} />);
  slots.declare("panes", (props?: { readonly reservedColumns?: number }) => (
    <PaneArea
      host={host}
      app={app}
      actions={actions}
      reservedColumns={props?.reservedColumns ?? 0}
    />
  ));
  // A pane belongs to the session and folder it was opened in.
  let session = client.get().activeSessionId;
  let workspace = app.get().runtime?.workspace;
  const stopClient = client.subscribe(() => {
    const next = client.get().activeSessionId;
    if (next === session) return;
    session = next;
    host.closeAll();
  });
  const stopApp = app.subscribe(() => {
    const next = app.get().runtime?.workspace;
    if (next === workspace) return;
    workspace = next;
    host.closeAll();
  });
  return {
    host,
    dispose() {
      stopClient();
      stopApp();
      host.closeAll();
    },
  };
}
