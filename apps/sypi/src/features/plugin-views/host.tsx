import { useSyncExternalStore, type ReactElement } from "react";
import type { ClientStore } from "../../state/client-store.ts";
import { selectMessageIds } from "../../state/selectors.ts";
import { useStore } from "../../state/store.ts";
import { useSlots } from "../../slots/slot.tsx";
import type { PluginViewsModel } from "./model.ts";
import { ViewsSurface } from "./nodes.tsx";

/**
 * The panels' slot content. They step aside while the conversation is empty (the welcome card keeps
 * the screen) and while a full-screen page has replaced the transcript (the page keeps it).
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
  return <ViewsSurface model={model} client={client} empty={empty || paged} />;
}
