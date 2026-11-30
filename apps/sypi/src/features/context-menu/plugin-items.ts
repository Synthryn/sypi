import type { PluginManifestMenu } from "../../../../../packages/protocol/src/schemas/plugin-manifest.ts";
import type { ActionRegistry } from "../../actions/registry.ts";
import type { ClientStore } from "../../state/client-store.ts";
import { createStore } from "../../state/create-store.ts";
import { commandActionId } from "../plugin-views/commands.ts";
import { selectDraft } from "../../state/selectors.ts";
import { replaceDraft } from "./draft.ts";
import { fill } from "../session-commands/model.ts";
import { displayNameOf, pluginNames } from "../tool-cards/plugin-names.ts";
import type { CodeTarget, LinkTarget, PathTarget } from "./items-refs.ts";
import type { MessageTarget } from "./items-message.ts";
import type { MenuEntry } from "./registry.ts";
import { messageMarkdown } from "./text.ts";

/** The context menu items an installed package declares, by package id. */
export interface PluginMenus {
  readonly package: string;
  readonly items: readonly PluginManifestMenu[];
}

/** Filled from the installed extensions, like the package names; empty until they are listed. */
export const pluginMenus = createStore<readonly PluginMenus[]>([]);

/** Replaces the menu items with those the enabled extensions declare. */
export function setPluginMenus(
  installed: readonly {
    readonly id: string;
    readonly enabled?: boolean;
    readonly menus?: readonly PluginManifestMenu[];
  }[],
): void {
  pluginMenus.set(
    installed.flatMap(({ id, enabled, menus }) =>
      enabled === false || menus === undefined || menus.length === 0
        ? []
        : [{ package: id, items: menus }],
    ),
  );
}

/** What the command is given: the text of the thing the menu was opened on. */
function argumentOf(client: ClientStore, kind: string, payload: unknown): string {
  switch (kind) {
    case "message":
      return messageMarkdown(client.get(), (payload as MessageTarget).ids);
    case "code":
      return (payload as CodeTarget).code;
    case "path":
      return (payload as PathTarget).path;
    default:
      return (payload as LinkTarget).url;
  }
}

/**
 * One entry per declared item. The command runs as the package's slash command does, so the
 * person's consent and the "plugin commands" settings apply; an item whose command is not on
 * offer (the package is off, or the command is hidden) is left out.
 */
export function pluginEntries(
  client: ClientStore,
  actions: ActionRegistry,
  sets: readonly PluginMenus[],
): readonly MenuEntry<unknown>[] {
  return sets.flatMap(({ package: pkg, items }) =>
    items.map(
      (item, at): MenuEntry<unknown> => ({
        id: `plugin.${pkg}.${item.id}`,
        target: item.target,
        order: 100 + at,
        group: `plugin.${pkg}`,
        heading: (_, { config }) =>
          fill(config.contextMenu.pluginHeading, { plugin: displayNameOf(pluginNames.get(), pkg) }),
        label: () => item.label,
        when: (_, { config }) =>
          config.contextMenu.pluginItems &&
          actions.get(commandActionId(pkg, item.command)) !== undefined,
        async run(target, { config }) {
          const text = argumentOf(client, item.target, target.payload);
          if (item.prefill !== undefined) {
            // A slash command must start the message, so it never overwrites text already typed.
            const id = client.get().activeSessionId;
            if (id !== undefined && selectDraft(client.get(), id).trim() !== "")
              throw new Error(config.contextMenu.prefillBusy);
            replaceDraft(client, actions, `/${item.command} ${item.prefill} ${text}`);
            return;
          }
          const result = await actions.run(commandActionId(pkg, item.command), text);
          if (!result.ok) throw new Error(result.reason);
        },
      }),
    ),
  );
}
