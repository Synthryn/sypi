import { useMemo } from "react";
import { buildCatalog } from "../actions/catalog.ts";
import { useEnvironment } from "../theme/context.tsx";

/** `ctrl+shift+p` as `Ctrl+Shift+P`. */
export const formatChord = (chord: string): string =>
  chord
    .split("+")
    .map((part) => (part.length === 0 ? part : part[0]?.toUpperCase() + part.slice(1)))
    .join("+");

/** The first key bound to an action under the user's keymap, ready to show; `undefined` when unbound. */
export function useShortcut(id: string): string | undefined {
  const { actions, config } = useEnvironment();
  const catalog = useMemo(
    () => buildCatalog(actions.list(), config.actions),
    [actions, config.actions],
  );
  const key = catalog.actions.find((action) => action.id === id)?.keys[0];
  return key === undefined ? undefined : formatChord(key);
}
