import type { FeatureContext } from "../feature.ts";
import { CONNECTING_SESSION } from "../../runtime/pending.ts";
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
  /** Has the host draw panes of these kinds for `owner`; each returned function stops one. */
  readonly draw: (kinds: readonly string[], owner: string) => (() => void)[];
  readonly dispose: () => void;
} {
  const host = createPaneHost({ app, config, actions, mux: createMux({ config }) });
  // Registered, not declared: a registration can be undone, so nothing stays drawn once the surface is gone.
  const area = slots.register({
    slot: "panes",
    owner: "host:terminals",
    op: { kind: "replace" },
    render: (props?: { readonly reservedColumns?: number }) => (
      <PaneArea
        host={host}
        app={app}
        actions={actions}
        reservedColumns={props?.reservedColumns ?? 0}
      />
    ),
  });
  // A pane belongs to the session and folder it was opened in. The runtime naming them for the
  // first time (a slow start under load) is not a switch: the pane was opened for exactly those.
  let session = client.get().activeSessionId;
  let workspace = app.get().runtime?.workspace;
  const stopClient = client.subscribe(() => {
    const next = client.get().activeSessionId;
    if (next === session) return;
    const attaching = session === undefined || session === CONNECTING_SESSION;
    session = next;
    if (!attaching) host.closeAll();
  });
  const stopApp = app.subscribe(() => {
    const next = app.get().runtime?.workspace;
    if (next === workspace) return;
    const attaching = workspace === undefined;
    workspace = next;
    if (!attaching) host.closeAll();
  });
  return {
    host,
    draw: (kinds, owner) =>
      kinds.flatMap((kind) => {
        const drawn = slots.register({
          slot: `pane.${kind}`,
          owner,
          op: { kind: "replace" },
          render: (props: PaneProps) => <PaneTerminal {...props} />,
        });
        return drawn.ok ? [() => drawn.registration.dispose()] : [];
      }),
    dispose() {
      if (area.ok) area.registration.dispose();
      stopClient();
      stopApp();
      host.closeAll();
    },
  };
}
