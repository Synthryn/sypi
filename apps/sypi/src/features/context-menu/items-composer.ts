import type { ActionRegistry } from "../../actions/registry.ts";
import type { ClientStore } from "../../state/client-store.ts";
import { selectDraft } from "../../state/selectors.ts";
import { replaceDraft } from "./draft.ts";
import type { MenuEntry, MenuServices } from "./registry.ts";

/**
 * The message box's items. They act on the whole draft: SyTUI exports no way to read or set the
 * field's selection or caret.
 */
export function composerEntries(
  client: ClientStore,
  actions: ActionRegistry,
): readonly MenuEntry[] {
  const draft = (): string => selectDraft(client.get(), client.get().activeSessionId ?? "");
  const entry = (
    id: string,
    order: number,
    label: (text: MenuServices["config"]["contextMenu"]) => string,
    run: (services: MenuServices) => void | Promise<void>,
    needsDraft = false,
  ): MenuEntry => ({
    id: `composer.${id}`,
    target: "composer",
    order,
    label: (_, { config }) => label(config.contextMenu),
    ...(needsDraft ? { when: () => draft() !== "" } : {}),
    run: (_, services) => run(services),
  });
  return [
    entry(
      "cut",
      0,
      (text) => text.cutDraft,
      ({ copy }) => {
        copy(draft());
        replaceDraft(client, actions, "");
      },
      true,
    ),
    entry(
      "copy",
      1,
      (text) => text.copyDraft,
      ({ copy }) => copy(draft()),
      true,
    ),
    entry(
      "paste",
      2,
      (text) => text.pasteDraft,
      async ({ readText }) => {
        if (readText === undefined) return;
        const pasted = await readText();
        replaceDraft(client, actions, `${draft()}${pasted}`);
      },
    ),
    entry(
      "clear",
      3,
      (text) => text.clearDraft,
      () => replaceDraft(client, actions, ""),
      true,
    ),
    entry(
      "newline",
      4,
      (text) => text.newLine,
      () => replaceDraft(client, actions, `${draft()}\n`),
    ),
  ];
}
