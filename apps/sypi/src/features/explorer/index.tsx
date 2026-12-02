import type { Registration } from "../../slots/registry.ts";
import type { Feature } from "../feature.ts";
import { createExplorer, EXPLORER_OPEN } from "./model.ts";
import { ExplorerSheet, ExplorerSidebar } from "./view.tsx";

const OWNER = "explorer";
const FOCUS_ACTION = "composer.focus";

/**
 * The workspace file tree: `/files [filter]` opens it in a sheet and, with the sidebar setting, it
 * also lives in the left sidebar. Folders are read when opened, git markers and the files the agent
 * edited are marked, and a selected file can be attached to the message as `@path`, opened in the
 * editor pane, shown on the review page or copied. Turned off, the command and the module go.
 */
export const explorerFeature: Feature = {
  id: "explorer",
  install({ slots, client, app, config, actions }) {
    const explorer = createExplorer({ client, app, config, actions });
    const sheet = slots.register({
      slot: "palette",
      owner: OWNER,
      op: { kind: "add" },
      render: () => <ExplorerSheet explorer={explorer} />,
    });
    const undo = actions.provide({
      id: EXPLORER_OPEN,
      title: "Files",
      slash: ["files"],
      run(argument) {
        if (!config.get().explorer.enabled)
          return { ok: false, reason: "The file explorer is turned off in settings." };
        const filter = argument?.trim() ?? "";
        if (filter !== "") explorer.setFilter(filter);
        explorer.sheet.set(true);
        return undefined;
      },
    });
    const leave = (): void => {
      if (actions.get(FOCUS_ACTION) !== undefined) void actions.run(FOCUS_ACTION);
    };
    let sidebar: Registration | undefined;
    const sync = (): void => {
      const { enabled, sidebar: setting } = config.get().explorer;
      // The setting keeps it there; the sidebar key asks for it for this run.
      const wanted = setting || app.get().sidebars?.left === true;
      if (!enabled) explorer.sheet.set(false);
      if (enabled && wanted && sidebar?.active !== true) {
        const result = slots.register({
          slot: "sidebar.left",
          owner: OWNER,
          op: { kind: "add" },
          render: () => <ExplorerSidebar explorer={explorer} leave={leave} />,
        });
        sidebar = result.ok ? result.registration : undefined;
      } else if (!(enabled && wanted)) {
        sidebar?.dispose();
        sidebar = undefined;
      }
    };
    sync();
    const stops = [config.subscribe(sync), app.subscribe(sync)];
    return () => {
      for (const stop of stops) stop();
      sidebar?.dispose();
      undo();
      if (sheet.ok) sheet.registration.dispose();
      explorer.stop();
    };
  },
};
