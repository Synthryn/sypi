import type { ReactElement } from "react";
import { CommandPalette } from "sytui";
import type { ActionRegistry } from "../../actions/registry.ts";
import type { ClientStore } from "../../state/client-store.ts";
import { useStore } from "../../state/store.ts";
import { type Store } from "../../state/create-store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { LIST_CLASSES } from "../palette/classes.ts";
import { fill } from "../session-commands/model.ts";
import { REVEAL_ACTION } from "../transcript/index.ts";
import type { Pins } from "./pins.ts";

/**
 * The pinned messages of the open session as a searchable list. Choosing one scrolls to it (even
 * from an earlier run: the list keeps the start of each message); the second group unpins.
 */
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
  const list = all[sessionId] ?? [];
  if (!shown) return null;
  const jump = list.map((pin) => ({
    id: pin.id,
    label: pin.text,
    description: pin.role === "user" ? config.fork.userRole : config.fork.assistantRole,
  }));
  const unpin = list.map((pin) => ({
    id: pin.id,
    label: fill(ui.pinsUnpinLabel, { text: pin.text }),
  }));
  return (
    <CommandPalette
      isOpen
      onOpenChange={(next) => {
        if (!next) open.set(false);
      }}
      title={ui.pinsTitle}
      placeholder={list.length === 0 ? ui.pinsEmpty : ui.pinsPlaceholder}
      classes={LIST_CLASSES}
      sources={[
        { id: "pins", title: ui.pinsTitle, items: jump },
        { id: "unpin", title: ui.pinsUnpinTitle, items: unpin },
      ]}
      onAction={(item, source) => {
        open.set(false);
        if (source.id === "unpin") pins.remove(sessionId, item.id);
        else void actions.run(REVEAL_ACTION, item.id);
      }}
    />
  );
}
