import type { RuntimeControl } from "../../runtime/control.ts";
import type { Feature } from "../feature.ts";
import { createDirectories, DIRS_ADD, DIRS_OPEN } from "./model.ts";
import { DirectoriesView } from "./view.tsx";

const OWNER = "directories";

/**
 * `/add-dir <path>` adds another directory to this session's workspace (the agent reads and writes
 * its files by absolute path, `@` mentions and the file explorer list it) and `/dirs` lists the
 * session's directories and removes them. They belong to the session, never to the whole install.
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
        render: (() => (
          <DirectoriesView
            app={app}
            sheet={model.sheet}
            onRemove={(path) => void model.remove(path)}
          />
        )) as never,
      });
      const undo = [
        actions.provide({
          id: DIRS_ADD,
          title: "Add a directory to the session",
          slash: ["add-dir"],
          run: (argument) => model.add(argument ?? ""),
        }),
        actions.provide({
          id: DIRS_OPEN,
          title: "Session directories",
          slash: ["dirs"],
          run() {
            void model.sync();
            model.sheet.set(true);
            return undefined;
          },
        }),
      ];
      // The roots belong to the session served now: read them for it, once the runtime is there.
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
