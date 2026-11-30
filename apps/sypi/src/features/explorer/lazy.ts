import type { Feature } from "../feature.ts";
import { lazyFeature } from "../lazy.ts";
import { explorerFeature } from "./index.tsx";
import { EXPLORER_OPEN } from "./model.ts";

/**
 * The file tree installs the first time `/files` runs, or at once when the sidebar setting asks for
 * it (now or later), so a session that never opens it holds no store and no subscription for it.
 */
export const lazyExplorer = (): Feature =>
  lazyFeature({
    id: "explorer",
    actions: [{ id: EXPLORER_OPEN, title: "Files", slash: ["files"] }],
    build: () => explorerFeature,
    early({ config }, install) {
      const check = (): void => {
        const { enabled, sidebar } = config.get().explorer;
        if (enabled && sidebar) install();
      };
      check();
      return config.subscribe(check);
    },
  });
