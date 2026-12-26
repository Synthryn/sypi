import { createElement, type ReactElement } from "react";
import { Contained } from "../ui/contained.tsx";
import type { SlotRegistry } from "../slots/registry.ts";
import type { Store } from "../state/create-store.ts";

/** What a full-screen page takes over while open: it replaces the transcript, the rest steps aside. */
const HIDDEN = ["composer", "todos", "intent", "stop", "session.dock", "session.pills"] as const;

/** Steps the slots around the transcript aside for a page: their defaults and everything added below `priority`. */
export function hideForPage(slots: SlotRegistry, owner: string, priority: number) {
  return HIDDEN.map((slot) =>
    // The stop slot is protected from removal, so it is replaced by nothing instead.
    slots.register(
      slot === "stop"
        ? { slot, owner, op: { kind: "replace" }, priority, render: () => null }
        : { slot, owner, op: { kind: "remove" }, priority },
    ),
  );
}

/** A full-screen page whose failure draws a card with a way out: the composer is not there to take the keys. */
export function pageContained(
  owner: string,
  close: () => void,
  render: () => ReactElement,
): () => ReactElement {
  const Page = (): ReactElement => render();
  return () =>
    createElement(Contained, { what: owner, shape: "page", onClose: close }, createElement(Page));
}

/** What each registry's open pages do to close themselves, by owner. */
const closers = new WeakMap<SlotRegistry, Map<string, () => void>>();

/** Closes every full-screen page that is open and says whether there was one: how Home leaves a page. */
export function closePages(slots: SlotRegistry): boolean {
  let closed = false;
  for (const [owner, close] of closers.get(slots) ?? []) {
    if (!slots.resolve("transcript").some((item) => item.owner === owner)) continue;
    close();
    closed = true;
  }
  return closed;
}

/**
 * Shows `render` in place of the transcript whenever the page's state says it is open, until the
 * returned function is called. `owner` names the page in the slot registry; `close` is how Home
 * leaves it.
 */
export function bindPage(
  slots: SlotRegistry,
  owner: string,
  page: Pick<Store<{ readonly open: boolean }>, "get" | "subscribe">,
  render: () => ReactElement,
  close: () => void,
): () => void {
  const owners = closers.get(slots) ?? new Map<string, () => void>();
  owners.set(owner, close);
  closers.set(slots, owners);
  const contained = pageContained(owner, close, render);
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
          render: contained,
        }),
        ...hideForPage(slots, owner, 1000),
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
    owners.delete(owner);
    stop();
    shown?.();
    shown = undefined;
  };
}
