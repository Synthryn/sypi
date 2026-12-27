import type { ActionRegistry } from "../../actions/registry.ts";
import type { AppStore } from "../../state/app-state.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { useActionLabel } from "../tour/label.ts";
import { CHEATSHEET_OPEN } from "./model.ts";

/**
 * `useActionLabel` for a first-screen hint line: the sheet is named `?` while typing that into the
 * empty composer opens it (not with the setting off, nor in vim normal mode), else by its key.
 */
export function useFirstScreenLabel(
  actions: ActionRegistry,
  app: AppStore,
): (id: string) => string {
  const label = useActionLabel(actions);
  const { config } = useEnvironment();
  const vimNormal = useStore(app, (state) => state.vimNormal);
  return (id) =>
    id === CHEATSHEET_OPEN && config.cheatsheet.questionMark && vimNormal !== true
      ? "?"
      : label(id);
}
