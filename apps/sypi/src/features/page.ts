import type { ReactElement } from "react";
import type { SlotRegistry } from "../slots/registry.ts";
import type { Store } from "../state/create-store.ts";

/** What a full-screen page takes over while open: it replaces the transcript, the rest steps aside. */
const HIDDEN = ["composer", "todos", "intent", "stop", "session.dock"] as const;

/**
 * Shows `render` in place of the transcript whenever the page's state says it is open, until the
 * returned function is called. `owner` names the page in the slot registry.
 */
export function bindPage(
  slots: SlotRegistry,
  owner: string,
  page: Pick<Store<{ readonly open: boolean }>, "get" | "subscribe">,
  render: () => ReactElement,
): () => void {
  let shown: (() => void) | undefined;
  const sync = (): void => {
    const open = page.get().open;
    if (open && shown === undefined) {
      const held = [
        slots.register({
          slot: "transcript",
          owner,
          op: { kind: "replace" },
          priority: 1000,
          render,
        }),
        ...HIDDEN.map((slot) =>
          slots.register({ slot, owner, op: { kind: "remove" }, priority: 1000 }),
        ),
      ];
      shown = () => {
        for (const result of held) if (result.ok) result.registration.dispose();
      };
    } else if (!open && shown !== undefined) {
      shown();
      shown = undefined;
    }
  };
  const stop = page.subscribe(sync);
  sync();
  return () => {
    stop();
    shown?.();
    shown = undefined;
  };
}
