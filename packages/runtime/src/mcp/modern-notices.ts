import type { Connection } from "./connection-types.ts";
import { listenModernMcp } from "./modern-listener.ts";
import { ModernToolCatalogue } from "./modern-tool-catalogue.ts";
import { batchNotifications } from "./notification-batch.ts";

/** Listens for a connection's changed lists in place of its earlier listener. */
export async function watchModernLists(
  connection: Connection,
  input: {
    readonly resources: readonly string[];
    readonly live: () => boolean;
    readonly policy: { readonly enabled: boolean; readonly debounceMs: number };
  },
): Promise<void> {
  const generation = connection.modernGeneration;
  if (!generation) return;
  const previous = connection.stopListening;
  delete connection.stopListening;
  // Off: the server is never asked to send them, so a changed list is only seen on an explicit refresh.
  if (!input.policy.enabled) return previous?.();
  const tools = () =>
    connection.catalogue instanceof ModernToolCatalogue ? connection.catalogue : undefined;
  const invalidate = (method: string) => {
    if (method === "notifications/prompts/list_changed")
      connection.contextCatalogue?.invalidate("prompts");
    if (
      method === "notifications/resources/list_changed" ||
      method === "notifications/resources/updated"
    )
      connection.contextCatalogue?.invalidate("resources");
  };
  const batch = batchNotifications(input.policy.debounceMs, (methods) =>
    methods.forEach(invalidate),
  );
  const listening = listenModernMcp({
    generation,
    resources: input.resources,
    signal: connection.controller.signal,
    current: input.live,
    notification: (method) => {
      if (method === "notifications/tools/list_changed") tools()?.listChanged();
      else batch.push(method);
    },
    unavailable: () => {
      batch.cancel();
      if (connection.modernGeneration !== generation) return;
      tools()?.invalidate();
      invalidate("notifications/prompts/list_changed");
      invalidate("notifications/resources/list_changed");
    },
  });
  // The earlier listener goes only once this one hears, so that no change falls between them.
  const stop = await listening.finally(previous);
  connection.stopListening = () => {
    batch.cancel();
    stop();
  };
}
