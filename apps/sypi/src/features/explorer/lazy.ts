import type { Feature } from "../feature.ts";
import { lazyFeature } from "../lazy.ts";
import { explorerFeature } from "./index.tsx";
import { EXPLORER_OPEN } from "./model.ts";

/**
 * The file tree installs the first time `/files` runs, or at once when the sidebar setting or the
 * sidebar key asks for it (now or later), so a session that never opens it holds no store and no subscription for it.
 */
export const lazyExplorer = (): Feature =>
  lazyFeature({
    id: "explorer",
    actions: [{ id: EXPLORER_OPEN, title: "Files", slash: ["files"] }],
    build: () => explorerFeature,
    early({ config, app }, install) {
      const check = (): void => {
        const { enabled, sidebar } = config.get().explorer;
        if (enabled && (sidebar || app.get().sidebars?.left === true)) void install();
      };
      check();
      const stops = [config.subscribe(check), app.subscribe(check)];
      return () => {
        for (const stop of stops) stop();
      };
    },
  });
