import type { ClientModule } from "../../client-extensions/api.ts";
import {
  currentFile,
  PANE_ESCAPE,
  PANES_CLOSE,
  PANES_FULLSCREEN,
  PANES_LAZYGIT,
  PANES_NEXT,
  PANES_NVIM,
  PANES_RESTART,
} from "../../features/panes/model.ts";
import { splitFeature } from "../split/index.tsx";

/**
 * The panes package: lazygit and Neovim on the host's terminal surface (their programs are the
 * person's `panes.kinds` settings) and split view. Turning the package off ends the programs it
 * opened and removes its actions and the split.
 */
export const panesModule: ClientModule = {
  activate({ context, control, terminals, package: pkg }) {
    if (terminals === undefined) throw new Error("the panes package declares no terminals");
    const { actions, client } = context;
    const noPane = { ok: false, reason: "No pane is open." } as const;
    const undo = [
      actions.provide({
        id: PANES_LAZYGIT,
        title: "Open lazygit",
        run: () => terminals.open("lazygit"),
      }),
      actions.provide({
        id: PANES_NVIM,
        title: "Open Neovim",
        run(argument) {
          const given = argument?.trim() ?? "";
          if (given === "") return terminals.open("nvim", { path: currentFile(client) });
          // `path:line` opens the file with the cursor on that line.
          const at = /^(.+):(\d+)$/u.exec(given);
          return at === null
            ? terminals.open("nvim", { path: given })
            : terminals.open("nvim", { path: at[1], line: Number(at[2]) });
        },
      }),
      actions.provide({
        id: PANES_FULLSCREEN,
        title: "Pane: toggle full screen",
        run: () => terminals.toggleFullscreen(),
      }),
      actions.provide({ id: PANES_NEXT, title: "Pane: next tab", run: () => terminals.next() }),
      actions.provide({
        id: PANES_CLOSE,
        title: "Pane: close",
        run() {
          const active = terminals.active();
          if (active === undefined) return noPane;
          terminals.close(active);
          return undefined;
        },
      }),
      actions.provide({
        id: PANES_RESTART,
        title: "Pane: restart",
        run() {
          const active = terminals.active();
          if (active === undefined) return noPane;
          terminals.restart(active);
          return undefined;
        },
      }),
      actions.provide({ id: PANE_ESCAPE, title: "Leave pane focus", run: () => terminals.leave() }),
    ];
    const stopSplit = splitFeature({ control, owner: `plugin:${pkg.id}` }).install(context);
    return () => {
      stopSplit();
      for (const step of undo.toReversed()) step();
    };
  },
};
