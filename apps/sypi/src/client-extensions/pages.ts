import { createStore } from "../state/create-store.ts";
import type { PluginManifestClientSurfaces } from "../../../../packages/protocol/src/schemas/plugin-manifest.ts";
import type { FeatureContext } from "../features/feature.ts";
import { bindPage } from "../features/page.ts";
import type { ClientExtensionApi, ClientPage } from "./api.ts";

/** The action that puts a package's declared page on screen. */
export const pageActionId = (pkg: string, page: string): string => `page.${pkg}.${page}`;

/** Focus returns to the message box when a page goes: the composer was hidden under it. */
const COMPOSER_FOCUS = "composer.focus";

/** The page registrar of one package: only what its manifest declares, all undone with the package. */
export function createPages(
  context: FeatureContext,
  pkg: string,
  declared: PluginManifestClientSurfaces,
): { readonly pages: ClientExtensionApi["pages"]; readonly dispose: () => void } {
  const { slots, actions } = context;
  const held = new Set<() => void>();
  return {
    pages: {
      register(id: string, page: ClientPage): () => void {
        const entry = declared.pages.find((candidate) => candidate.id === id);
        if (entry === undefined) throw new Error(`${pkg} declares no page "${id}"`);
        const state = createStore({ open: false });
        const close = (): void => {
          if (!state.get().open) return;
          state.set({ open: false });
          page.onClose?.();
          void actions.get(COMPOSER_FOCUS)?.run();
        };
        const unbind = bindPage(
          slots,
          `plugin:${pkg}.${id}`,
          state,
          () => page.render({ close }),
          close,
        );
        const undo = actions.provide({
          id: pageActionId(pkg, id),
          title: entry.title,
          slash: entry.slash,
          ...(entry.icon === undefined ? {} : { icon: entry.icon }),
          owner: `plugin:${pkg}`,
          run() {
            if (state.get().open) return;
            page.onOpen?.();
            state.set({ open: true });
          },
        });
        const remove = (): void => {
          close();
          unbind();
          undo();
          held.delete(remove);
        };
        held.add(remove);
        return remove;
      },
    },
    dispose() {
      for (const remove of held) remove();
    },
  };
}
