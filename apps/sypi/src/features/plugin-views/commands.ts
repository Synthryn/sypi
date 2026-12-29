import { COMMAND_ALIASES } from "../../actions/aliases.ts";
import type { ActionRegistry } from "../../actions/registry.ts";
import type { PluginViewsConfig } from "../../config/domains/plugin-views.ts";
import type { PluginViews } from "../../runtime/plugin-views.ts";
import { fill } from "../../text/template.ts";

const OWNER = "plugin:commands";

/** Closes the plugin panel nearest the composer; Escape in an idle composer runs it. */
export const PLUGIN_PANEL_CLOSE = "plugin.panel.close";

/** The action a package's slash command is registered as. */
export const commandActionId = (pkg: string, name: string): string =>
  `plugin.command.${pkg}.${name}`;

/** What the reviewed manifests add to a command: its icon and aliases, keyed `package/name`. */
export type CommandMeta = ReadonlyMap<
  string,
  { readonly icon?: string | undefined; readonly aliases?: readonly string[] | undefined }
>;

/** The icons and aliases of every installed package's commands. */
export const commandMetaOf = (
  extensions: readonly {
    readonly id: string;
    readonly commands: readonly {
      readonly name: string;
      readonly icon?: string | undefined;
      readonly aliases?: readonly string[] | undefined;
    }[];
  }[],
): CommandMeta =>
  new Map(extensions.flatMap((e) => e.commands.map((c) => [`${e.id}/${c.name}`, c] as const)));

/** `memory-list` reads as "Memory list" in a list of commands. */
const titleOf = (name: string): string => {
  const words = name.replace(/[-_.]+/g, " ").trim();
  return words === "" ? name : words.charAt(0).toUpperCase() + words.slice(1);
};

const names = (list: string): ReadonlySet<string> =>
  new Set(
    list
      .split(",")
      .map((name) => name.trim().toLowerCase())
      .filter((name) => name !== ""),
  );

/** Package commands, as `package/name`, that a client feature already draws under the same name. */
const CLIENT_FACES: Readonly<Record<string, true>> = { "goal/goal": true };

/**
 * The commands installed packages declare, as slash commands that take the typed text as their
 * argument (`/plan write the migration`). A name another action already uses stays with that
 * action and the package's command is offered as `/package:name`; one the person hid is left out;
 * a package that is turned off or removed takes its commands along.
 */
export function syncCommands(
  views: PluginViews,
  actions: ActionRegistry,
  config: () => PluginViewsConfig,
  meta: CommandMeta = new Map(),
): void {
  actions.unregisterOwner(OWNER);
  const labels = config();
  if (!labels.commands) return;
  const hidden = names(labels.hiddenCommands);
  const claimed = new Set([
    ...actions.list().flatMap((action) => (action.slash ?? []).map((name) => name.toLowerCase())),
    ...Object.values(COMMAND_ALIASES).flat(),
  ]);
  for (const record of views.records()) {
    const { descriptor } = record;
    if (record.state !== "eligible" || descriptor.kind !== "command") continue;
    const name = descriptor.name.toLowerCase();
    if (hidden.has(name)) continue;
    const taken = claimed.has(name);
    if (taken && CLIENT_FACES[`${record.package.id}/${name}`]) continue;
    const slash = taken ? `${record.package.id}:${descriptor.name}` : descriptor.name;
    claimed.add(slash.toLowerCase());
    const extra = meta.get(`${record.package.id}/${descriptor.name}`);
    const icon = descriptor.icon ?? extra?.icon;
    // An alias another command already answers to stays with that command.
    const aliases = (descriptor.aliases ?? extra?.aliases ?? []).filter(
      (alias) => !hidden.has(alias) && !claimed.has(alias),
    );
    for (const alias of aliases) claimed.add(alias);
    const hint =
      descriptor.description === ""
        ? ""
        : fill(labels.commandHint, { description: descriptor.description });
    const subtitle = taken
      ? fill(labels.commandTaken, { name: descriptor.name, description: hint })
      : hint;
    actions.register({
      id: commandActionId(record.package.id, descriptor.name),
      title: titleOf(descriptor.name),
      ...(subtitle === "" ? {} : { subtitle }),
      ...(icon === undefined ? {} : { icon }),
      slash: [slash, ...aliases],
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
