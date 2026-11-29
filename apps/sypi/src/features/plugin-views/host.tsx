import { useSyncExternalStore, type ReactElement } from "react";
import type { ClientStore } from "../../state/client-store.ts";
import { selectMessageIds } from "../../state/selectors.ts";
import { useStore } from "../../state/store.ts";
import { useSlots } from "../../slots/slot.tsx";
import type { PluginViewsModel } from "./model.ts";
import { ViewsSurface } from "./nodes.tsx";

/**
 * The panels' slot content. On the home screen (empty conversation) they sit above the composer
 * like in a conversation, live ones only; they step aside while a full-screen page has replaced
 * the transcript (the page keeps it).
 */
export function ViewsHost({
  model,
  client,
}: {
  readonly model: PluginViewsModel;
  readonly client: ClientStore;
}): ReactElement {
  const empty = useStore(client, (s) =>
    s.activeSessionId === undefined ? true : selectMessageIds(s, s.activeSessionId).length === 0,
  );
  const slots = useSlots();
  useSyncExternalStore(
    (listener) => slots.subscribe(listener),
    () => slots.generation("transcript"),
  );
  const paged = slots.resolve("transcript").some((item) => item.kind === "replace");
  return <ViewsSurface model={model} client={client} hidden={paged} home={empty} />;
}
