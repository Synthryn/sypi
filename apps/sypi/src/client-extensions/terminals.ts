import type { PluginManifestClientSurfaces } from "../../../../packages/protocol/src/schemas/plugin-manifest.ts";
import type { ActionResult } from "../actions/registry.ts";
import { PANE_KINDS, type PaneKind } from "../config/domains/panes.ts";
import type { FeatureContext } from "../features/feature.ts";
import type { PaneHost } from "../features/panes/model.ts";
import type { ClientTerminals } from "./api.ts";

const isPaneKind = (id: string): id is PaneKind => PANE_KINDS.some((kind) => kind === id);

/** The surface the client draws terminals on, shared by every package and built when the first one needs it. */
export interface SharedTerminals {
  /** The terminals of one package: only its declared kinds, all ended when it is undone. */
  acquire(
    declared: PluginManifestClientSurfaces,
    context: FeatureContext,
  ): Promise<{ readonly terminals: ClientTerminals; readonly dispose: () => void }>;
  dispose(): void;
}

export function createSharedTerminals(): SharedTerminals {
  let surface: { readonly host: PaneHost; readonly dispose: () => void } | undefined;
  let building: Promise<void> | undefined;
  let users = 0;
  const release = (): void => {
    surface?.dispose();
    surface = undefined;
    building = undefined;
  };
  return {
    async acquire(declared, context) {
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
      const kinds = declared.terminals.map((terminal) => terminal.id);
      const mine = (id: string): boolean =>
        kinds.some((kind) => id === kind || id.startsWith(`${kind}:`));
      let done = false;
      return {
        terminals: {
          open(id, target): ActionResult | Promise<ActionResult> {
            if (!kinds.includes(id))
              return { ok: false, reason: `no terminal "${id}" is declared` };
            // The program is the person's own setting for this kind; the package only names it.
            if (!isPaneKind(id)) return { ok: false, reason: `no settings for terminal "${id}"` };
            return host().open(id, target?.path, target?.line);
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
          surface?.host.closeKinds(kinds);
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
