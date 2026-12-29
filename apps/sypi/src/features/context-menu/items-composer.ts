import type { ActionRegistry } from "../../actions/registry.ts";
import type { ClientStore } from "../../state/client-store.ts";
import { selectDraft } from "../../state/selectors.ts";
import { pastedInto, selectAllIn, selectionIn } from "../composer/whole-paste.ts";
import { replaceDraft } from "./draft.ts";
import type { MenuEntry, MenuServices } from "./registry.ts";

/**
 * The message box's items. Paste goes to the caret; cut and copy take the selection, or else the
 * whole draft. "Select all" is offered only by a SyTUI whose field can select its text.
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
  const selection = () => selectionIn(client, draft());
  return [
    entry(
      "cut",
      0,
      (text) => (selection() === undefined ? text.cutDraft : text.cutSelection),
      ({ copy }) => {
        const selected = selection();
        copy(selected?.text ?? draft());
        replaceDraft(client, actions, selected?.rest ?? "");
      },
      true,
    ),
    entry(
      "copy",
      1,
      (text) => (selection() === undefined ? text.copyDraft : text.copySelection),
      ({ copy }) => copy(selection()?.text ?? draft()),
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
    {
      ...entry(
        "selectAll",
        3,
        (text) => text.selectAll,
        () => {
          selectAllIn(client)?.();
          if (actions.get("composer.focus") !== undefined) void actions.run("composer.focus");
        },
      ),
      when: () => draft() !== "" && selectAllIn(client) !== undefined,
    },
    entry(
      "clear",
      4,
      (text) => text.clearDraft,
      () => replaceDraft(client, actions, ""),
      true,
    ),
    entry(
      "newline",
      5,
      (text) => text.newLine,
      () => replaceDraft(client, actions, `${draft()}\n`),
    ),
  ];
}
