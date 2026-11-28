import type { ReactElement } from "react";
import { CommandPalette } from "sytui";
import type { ActionRegistry } from "../../actions/registry.ts";
import type { ClientStore } from "../../state/client-store.ts";
import { selectMessage } from "../../state/selectors.ts";
import { useStore, type Store } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { excerpt } from "../fork/model.ts";
import { LIST_CLASSES } from "../palette/classes.ts";
import { REVEAL_ACTION } from "../transcript/index.ts";
import type { Pins } from "./pins.ts";
import { messageMarkdown } from "./text.ts";

/** The pinned messages of the open session as a searchable list; choosing one scrolls to it. */
export function PinsList({
  open,
  pins,
  client,
  actions,
}: {
  readonly open: Store<boolean>;
  readonly pins: Pins;
  readonly client: ClientStore;
  readonly actions: ActionRegistry;
}): ReactElement | null {
  const shown = useStore(open, (value) => value);
  const all = useStore(pins.store, (value) => value);
  const sessionId = useStore(client, (state) => state.activeSessionId ?? "");
  const { config } = useEnvironment();
  const ui = config.contextMenu;
  const items = (all[sessionId] ?? []).flatMap((id) => {
    const message = selectMessage(client.get(), id);
    const label = excerpt(messageMarkdown(client.get(), [id]), config.fork.excerptChars);
    if (message === undefined || label === "") return [];
    return [
      {
        id,
        label,
        description: message.role === "user" ? config.fork.userRole : config.fork.assistantRole,
      },
    ];
  });
  if (!shown) return null;
  return (
    <CommandPalette
      isOpen
      onOpenChange={(next) => {
        if (!next) open.set(false);
      }}
      title={ui.pinsTitle}
      placeholder={items.length === 0 ? ui.pinsEmpty : ui.pinsPlaceholder}
      classes={LIST_CLASSES}
      sources={[{ id: "pins", title: ui.pinsTitle, items }]}
      onAction={(item) => {
        open.set(false);
        void actions.run(REVEAL_ACTION, item.id);
      }}
    />
  );
}
