import type { InstalledExtension } from "../../runtime/extensions.ts";
import type { SlotRegistry } from "../../slots/registry.ts";

const owner = (id: string): `plugin:${string}` => `plugin:${id}`;

/**
 * Draws what installed, enabled extensions declare and nothing else: their status segments appear when they are installed or turned on and are gone when removed or off.
 * Contributions only add surfaces; none of them grants an extension anything.
 */
export function createContributions(deps: { readonly slots: SlotRegistry }) {
  const known = new Set<string>();
  const drop = (id: string): void => {
    deps.slots.removeOwner(owner(id));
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
