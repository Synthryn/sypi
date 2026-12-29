import {
  detectEnvironment,
  useEnvironment as useTerminalEnvironment,
  type SytuiEnvironment,
} from "@synthryn/sytui";
import { useMemo } from "react";
import { buildCatalog, type ActionCatalog } from "../actions/catalog.ts";
import { hintKey } from "../actions/hint-keys.ts";
import type { ActionRegistry, ActionSpec } from "../actions/registry.ts";
import type { SypiConfig } from "../config/schema.ts";
import { useEnvironment } from "../theme/context.tsx";

const NAMES: Readonly<Record<string, string>> = {
  escape: "Esc",
  pageup: "PgUp",
  pagedown: "PgDn",
  arrowup: "Up",
  arrowdown: "Down",
};

/** The one spelling of a key on screen: `ctrl+shift+p` as `Ctrl+Shift+P`. */
export const formatChord = (chord: string): string =>
  chord
    .split("+")
    .map((part) => NAMES[part] ?? `${part.slice(0, 1).toUpperCase()}${part.slice(1)}`)
    .join("+");

const built = new WeakMap<
  ActionRegistry,
  { list: readonly ActionSpec[]; overrides: SypiConfig["actions"]; catalog: ActionCatalog }
>();

/** One catalog per registry state and overrides, shared by every button that shows a shortcut. */
function catalogOf(actions: ActionRegistry, overrides: SypiConfig["actions"]): ActionCatalog {
  const list = actions.list();
  const known = built.get(actions);
  if (
    known !== undefined &&
    known.overrides === overrides &&
    known.list.length === list.length &&
    known.list.every((spec, at) => spec === list[at])
  )
    return known.catalog;
  const catalog = buildCatalog(list, overrides);
  built.set(actions, { list, overrides, catalog });
  return catalog;
}

/** The terminal as its own replies describe it; its name decides until they arrive. */
export function useTerminal(): SytuiEnvironment {
  try {
    return useTerminalEnvironment();
  } catch {
    return detectEnvironment(); // no running SyTUI app (unit tests)
  }
}

/**
 * The key to show for an action, ready to print: the first bound one that arrives in this terminal.
 * `builtIn` are keys that also work while the user has not rebound it. `undefined` when unbound.
 */
export function useShortcut(id: string, builtIn: readonly string[] = []): string | undefined {
  const { actions, config } = useEnvironment();
  const terminal = useTerminal();
  const catalog = useMemo(() => catalogOf(actions, config.actions), [actions, config.actions]);
  const action = catalog.actions.find((candidate) => candidate.id === id);
  if (action === undefined) return undefined;
  const extra = action.keySource === "default" ? builtIn.filter((chord) => chord !== "") : [];
  const key = hintKey([...action.keys, ...extra], terminal);
  return key === undefined ? undefined : formatChord(key);
}
