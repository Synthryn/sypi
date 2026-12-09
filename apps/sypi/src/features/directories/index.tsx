import type { RuntimeControl } from "../../runtime/control.ts";
import type { Feature } from "../feature.ts";
import { resolve } from "node:path";
import { createDirectories, DIRS_ADD, DIRS_OPEN, DIRS_REMOVE } from "./model.ts";
import { DirectoriesView } from "./view.tsx";

const OWNER = "directories";

/**
 * `/add-dir <path>` adds another directory to this workspace (the agent reads and writes
 * its files by absolute path, `@` mentions and the file explorer list it) and `/dirs` lists the
 * workspace's directories and removes them. Every session in the workspace shares them.
 */
export function directoriesFeature(deps: { readonly control: RuntimeControl }): Feature {
  return {
    id: "directories",
    install({ slots, actions, client, app, config }) {
      const { control } = deps;
      const model = createDirectories({ client, app, config, control });
      const registration = slots.register({
        slot: "palette",
        owner: OWNER,
        op: { kind: "add" },
        render: () => (
          <DirectoriesView
            app={app}
            sheet={model.sheet}
            onRemove={(path) => void model.remove(path)}
          />
        ),
      });
      const openList = (): undefined => {
        void model.sync();
        model.sheet.set(true);
        return undefined;
      };
      const undo = [
        actions.provide({
          id: DIRS_ADD,
          title: "Add a directory to the workspace",
          slash: ["add-dir"],
          run: (argument) => model.add(argument ?? ""),
        }),
        actions.provide({
          id: DIRS_REMOVE,
          title: "Remove a directory from the workspace",
          slash: ["remove-dir"],
          hidden: true,
          run(argument) {
            const input = argument?.trim() ?? "";
            // Without a path the list opens, where each directory has its own remove button.
            if (input === "") return openList();
            return model.remove(resolve(app.get().runtime?.workspace ?? process.cwd(), input));
          },
        }),
        actions.provide({
          id: DIRS_OPEN,
          title: "Workspace directories",
          slash: ["dirs"],
          run: openList,
        }),
      ];
      // The roots belong to the workspace, but a session switch can follow a new runtime: read them again, once the runtime is there.
      let served: string | undefined;
      const follow = (): void => {
        const session = client.get().activeSessionId;
        if (session === served || control.directories === undefined) return;
        served = session;
        void model.sync();
      };
      follow();
      const stopClient = client.subscribe(follow);
      const stopContext = control.onContextChanged?.(follow);
      return () => {
        stopClient();
        stopContext?.();
        for (const step of undo.toReversed()) step();
        if (registration.ok) registration.registration.dispose();
        model.sheet.set(false);
      };
    },
  };
}
