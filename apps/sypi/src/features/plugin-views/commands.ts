import type { ActionRegistry } from "../../actions/registry.ts";
import type { PluginViewsConfig } from "../../config/domains/plugin-views.ts";
import type { PluginViews } from "../../runtime/plugin-views.ts";
import { fill } from "../extensions/kit.tsx";

const OWNER = "plugin:commands";

/** The action a package's slash command is registered as. */
export const commandActionId = (pkg: string, name: string): string =>
  `plugin.command.${pkg}.${name}`;

const names = (list: string): ReadonlySet<string> =>
  new Set(
    list
      .split(",")
      .map((name) => name.trim().toLowerCase())
      .filter((name) => name !== ""),
  );

/**
 * The commands installed packages declare, as slash commands that take the typed text as their
 * argument (`/plan write the migration`). A name another action already uses, or one the person
 * hid, is left to that action; a package that is turned off or removed takes its commands along.
 */
export function syncCommands(
  views: PluginViews,
  actions: ActionRegistry,
  config: () => PluginViewsConfig,
): void {
  actions.unregisterOwner(OWNER);
  const labels = config();
  if (!labels.commands) return;
  const hidden = names(labels.hiddenCommands);
  const claimed = new Set(
    actions.list().flatMap((action) => (action.slash ?? []).map((name) => name.toLowerCase())),
  );
  for (const record of views.records()) {
    const { descriptor } = record;
    if (record.state !== "eligible" || descriptor.kind !== "command") continue;
    const name = descriptor.name.toLowerCase();
    if (hidden.has(name) || claimed.has(name)) continue;
    claimed.add(name);
    actions.register({
      id: commandActionId(record.package.id, descriptor.name),
      title: fill(labels.commandHint, { description: descriptor.description || descriptor.name }),
      slash: [descriptor.name],
      owner: OWNER,
      async run(argument) {
        const text = (argument ?? "").trim();
        const result = await views.run(
          record.package.id,
          descriptor.name,
          text === "" ? undefined : text,
        );
        return result.ok ? { ok: true } : { ok: false, reason: result.reason };
      },
    });
  }
}

export const unregisterCommands = (actions: ActionRegistry): number =>
  actions.unregisterOwner(OWNER);
