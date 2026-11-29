import type { Feature } from "../feature.ts";
import {
  createPaneHost,
  currentFile,
  PANE_ESCAPE,
  PANES_CLOSE,
  PANES_FULLSCREEN,
  PANES_LAZYGIT,
  PANES_NEXT,
  PANES_NVIM,
  PANES_RESTART,
} from "./model.ts";
import { createMux } from "../multiplexers/service.ts";
import { PaneArea, PaneTerminal, type PaneProps } from "./view.tsx";

/**
 * Programs on a pane next to the conversation: lazygit and Neovim on SyTUI's terminal surface.
 * The `panes` slot draws the area; each `pane.<kind>` slot draws one program. A pane lives while it
 * is mounted, so closing it, switching session or `/cd` ends its process group.
 */
export const panesFeature: Feature = {
  id: "panes",
  install({ slots, actions, app, client, config }) {
    const host = createPaneHost({ app, config, actions, mux: createMux({ config }) });
    slots.declare("pane.", ((props: PaneProps) => <PaneTerminal {...props} />) as never);
    slots.declare("panes", ((props?: { readonly reservedColumns?: number }) => (
      <PaneArea
        host={host}
        app={app}
        actions={actions}
        reservedColumns={props?.reservedColumns ?? 0}
      />
    )) as never);
    const undo = [
      actions.provide({
        id: PANES_LAZYGIT,
        title: "Open lazygit",
        run: () => host.open("lazygit"),
      }),
      actions.provide({
        id: PANES_NVIM,
        title: "Open Neovim",
        run(argument) {
          const given = argument?.trim() ?? "";
          if (given === "") return host.open("nvim", currentFile(client));
          // `path:line` opens the file with the cursor on that line.
          const at = /^(.+):(\d+)$/u.exec(given);
          return at === null ? host.open("nvim", given) : host.open("nvim", at[1], Number(at[2]));
        },
      }),
      actions.provide({
        id: PANES_FULLSCREEN,
        title: "Pane: toggle full screen",
        run: () => host.toggleFullscreen(),
      }),
      actions.provide({ id: PANES_NEXT, title: "Pane: next tab", run: () => host.next() }),
      actions.provide({
        id: PANES_CLOSE,
        title: "Pane: close",
        run() {
          const { active } = host.store.get();
          if (active === undefined) return { ok: false, reason: "No pane is open." };
          host.close(active);
          return undefined;
        },
      }),
      actions.provide({
        id: PANES_RESTART,
        title: "Pane: restart",
        run() {
          const { active } = host.store.get();
          if (active === undefined) return { ok: false, reason: "No pane is open." };
          host.restart(active);
          return undefined;
        },
      }),
      actions.provide({ id: PANE_ESCAPE, title: "Leave pane focus", run: () => host.leave() }),
    ];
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
    return () => {
      stopClient();
      stopApp();
      host.closeAll();
      for (const step of undo.toReversed()) step();
    };
  },
};
