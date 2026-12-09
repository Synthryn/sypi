import type { PluginManifestClientSurfaces } from "../../../../packages/protocol/src/schemas/plugin-manifest.ts";
import type { ActionResult } from "../actions/registry.ts";
import type { FeatureContext } from "../features/feature.ts";
import type { PaneHost } from "../features/panes/model.ts";
import type { ClientTerminals } from "./api.ts";

/** The surface the client draws terminals on, shared by every package and built when the first one needs it. */
export interface SharedTerminals {
  /** The terminals of package `owner`: only its declared kinds, all ended when it is undone. */
  acquire(
    owner: string,
    declared: PluginManifestClientSurfaces,
    context: FeatureContext,
  ): Promise<{ readonly terminals: ClientTerminals; readonly dispose: () => void }>;
  dispose(): void;
}

export function createSharedTerminals(): SharedTerminals {
  let surface:
    | {
        readonly host: PaneHost;
        readonly draw: (kinds: readonly string[], owner: string) => (() => void)[];
        readonly dispose: () => void;
      }
    | undefined;
  let building: Promise<void> | undefined;
  let users = 0;
  const release = (): void => {
    surface?.dispose();
    surface = undefined;
    building = undefined;
  };
  return {
    async acquire(owner, declared, context) {
      users += 1;
      building ??= import("../features/panes/surface.tsx").then((module) => {
        surface = module.createTerminalSurface(context);
        return undefined;
      });
      await building;
      const host = (): PaneHost => {
        if (surface === undefined) throw new Error("the terminal surface is closed");
        return surface.host;
      };
      // Only the bundled terminal-panes module brings the built-in programs.
      const builtin = declared.module === "terminal-panes";
      const kinds = declared.terminals.map((terminal) => terminal.id);
      const mine = (id: string): boolean =>
        host()
          .store.get()
          .panes.some((pane) => pane.id === id && pane.owner === owner);
      // Each declared kind is drawn by the host's terminal view for as long as this package is on.
      const drawn = surface === undefined ? [] : surface.draw(kinds, `plugin:${owner}`);
      let done = false;
      return {
        terminals: {
          open(id, target): ActionResult | Promise<ActionResult> {
            if (!kinds.includes(id))
              return { ok: false, reason: `no terminal "${id}" is declared` };
            // The program is the person's own setting for this kind; the package only names it.
            return host().open(id, target?.path, target?.line, { id: owner, builtin });
          },
          active() {
            const active = host().store.get().active;
            return active !== undefined && mine(active) ? active : undefined;
          },
          close(id) {
            if (mine(id)) host().close(id);
          },
          restart(id) {
            if (mine(id)) host().restart(id);
          },
          next: () => host().next(),
          toggleFullscreen: () => host().toggleFullscreen(),
          leave: () => host().leave(),
        },
        dispose() {
          if (done) return;
          done = true;
          for (const stop of drawn) stop();
          surface?.host.closeOwner(owner);
          users -= 1;
          if (users === 0) release();
        },
      };
    },
    dispose() {
      users = 0;
      release();
    },
  };
}
