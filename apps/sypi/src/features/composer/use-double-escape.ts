import { useRef } from "react";
import type { ActionRegistry } from "../../actions/registry.ts";
import type { SypiConfig } from "../../config/schema.ts";
import { SESSION_TREE } from "../fork/index.tsx";

/**
 * Two Escape presses within `composer.doubleEscapeMs` while `idle` (an empty composer, nothing
 * running, no popover open) run the action `composer.doubleEscape` names. Returns whether the
 * key was the second press, which the composer then consumes.
 */
export function useDoubleEscape(
  config: SypiConfig["composer"],
  actions: ActionRegistry,
  refuse: (reason: string) => void,
): (
  event: { readonly key: string; readonly modifiers: readonly string[] },
  idle: boolean,
) => boolean {
  const last = useRef(0);
  return (event, idle) => {
    if (event.key !== "Escape" || event.modifiers.length > 0) return false;
    if (config.doubleEscape === "none" || !idle) return false;
    const now = Date.now();
    const twice = now - last.current <= config.doubleEscapeMs;
    last.current = twice ? 0 : now;
    if (!twice) return false;
    // Whichever package supplies a `rewind` command; none installed means the run is refused.
    const target =
      config.doubleEscape === "tree"
        ? SESSION_TREE
        : (actions.list().find(({ id }) => /^plugin\.command\..+\.rewind$/u.test(id))?.id ??
          "rewind");
    void (async () => {
      const result = await actions.run(target);
      if (!result.ok) refuse(result.reason);
    })();
    return true;
  };
}
