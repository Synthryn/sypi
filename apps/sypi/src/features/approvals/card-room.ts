import { regionsFor } from "../../shell/regions.ts";
import type { AppStore } from "../../state/app-state.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";

/** The columns left to the page: the window's, less the sidebars docked beside it. */
export function useCardRoom(app: AppStore, columns: number, rows: number): number {
  const { config } = useEnvironment();
  const focusMode = useStore(app, (state) => state.focus === true);
  const prefs = useStore(app, (state) => state.sidebars);
  const docked = regionsFor(
    config.layout,
    columns,
    rows,
    focusMode,
    prefs,
    config.ui.mode === "zen",
  );
  return (
    columns -
    (docked.left ? config.layout.leftSidebarWidth : 0) -
    (docked.right ? config.layout.rightSidebarWidth : 0)
  );
}
