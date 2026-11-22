import type { ActionRegistry } from "../../actions/registry.ts";
import type { ControlResult } from "../../runtime/control.ts";
import type { InstalledExtension } from "../../runtime/extensions.ts";
import type { SlotRegistry } from "../../slots/registry.ts";

const owner = (id: string): `plugin:${string}` => `plugin:${id}`;

/**
 * Draws what installed, enabled extensions declare and nothing else: their status segments and
 * palette actions appear when they are installed or turned on and are gone when removed or off.
 * Contributions only add surfaces; none of them grants an extension anything.
 */
export function createContributions(deps: {
  readonly slots: SlotRegistry;
  readonly actions: ActionRegistry;
  /** Sends a slash command to the session. */
  readonly run: (command: string) => Promise<ControlResult>;
}) {
  const known = new Set<string>();
  const drop = (id: string): void => {
    deps.slots.removeOwner(owner(id));
    deps.actions.unregisterOwner(owner(id));
    known.delete(id);
  };
  const add = (extension: InstalledExtension): void => {
    known.add(extension.id);
    for (const segment of extension.surfaces.statusSegments) {
      deps.slots.register({
        slot: `statusline.segment.${extension.id}.${segment.id}`,
        owner: owner(extension.id),
        op: { kind: "add" },
        render: (() => segment.text) as never,
      });
    }
    for (const action of extension.surfaces.actions) {
      deps.actions.register({
        id: `extension.${extension.id}.${action.id}`,
        title: action.title,
        owner: owner(extension.id),
        run: () => deps.run(action.command),
      });
    }
  };
  return {
    /** Make the screen match `installed`: drop what left or turned off, redraw the rest. */
    sync(installed: readonly InstalledExtension[]): void {
      const live = installed.filter((extension) => extension.enabled);
      for (const id of known) drop(id);
      for (const extension of live) add(extension);
    },
    dispose(): void {
      for (const id of known) drop(id);
    },
  };
}
