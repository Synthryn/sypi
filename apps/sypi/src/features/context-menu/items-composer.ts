import type { ActionRegistry } from "../../actions/registry.ts";
import type { ClientStore } from "../../state/client-store.ts";
import { selectDraft } from "../../state/selectors.ts";
import { pastedInto } from "../composer/whole-paste.ts";
import { replaceDraft } from "./draft.ts";
import type { MenuEntry, MenuServices } from "./registry.ts";

/**
 * The message box's items. Paste goes to the caret; the others act on the whole draft, and there is no
 * "Select all", because SyTUI exports no way to set the field's selection.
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
        replaceDraft(client, actions, pastedInto(client, draft(), pasted));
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
