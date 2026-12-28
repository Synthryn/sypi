import { useEffect, useState } from "react";
import type { DirectStateEvent } from "@synthryn/sytui";
import type { MessageActionsConfig } from "../../config/domains/message-actions.ts";
import { useStore } from "../../state/store.ts";
import type { ClientState, ClientStore } from "../../state/client-store.ts";
import { useMetrics } from "../../ui/metrics.ts";
import { contextMenus } from "../context-menu/controller.ts";
import type { ContextTargetProps } from "../context-menu/target.ts";

function isNewestReply(state: ClientState, messageId: string): boolean {
  const message = state.entities.messages[messageId];
  if (message?.role !== "assistant") return false;
  const ids = state.entities.sessions[message.sessionId]?.messageIds ?? [];
  for (let at = ids.length - 1; at >= 0; at -= 1) {
    const id = ids[at] ?? "";
    if (state.entities.messages[id]?.role === "assistant") return id === messageId;
  }
  return false;
}

/**
 * Whether a message's action bar is drawn and shown, and the hover and focus handlers that decide
 * it, added to the message's context-menu target props. `eligible` is false for what carries no
 * bar (system lines, later pieces of a turn, a reply still streaming).
 */
export function useBarState(
  ui: MessageActionsConfig,
  eligible: boolean,
  target: ContextTargetProps,
  client: ClientStore,
  lastId: string,
  newestOnly: boolean,
): { readonly barShown: boolean; readonly visible: boolean; readonly props: ContextTargetProps } {
  const newest = useStore(client, (s) => ui.latest && isNewestReply(s, lastId));
  const [over, setOver] = useState(false);
  const [held, setHeld] = useState(false);
  const [tapped, setTapped] = useState(false);
  const { touch } = useMetrics();
  const menuOpen = useStore(contextMenus.open, (open) => open !== undefined);
  // A menu opened on the message sits anchored to its height, and the pointer moving onto the menu ends
  // the hover: the bar stays while the menu is up so the message does not shrink under it.
  useEffect(() => {
    if (!menuOpen) setOver(false);
  }, [menuOpen]);
  const barShown = ui.enabled && eligible && (!newestOnly || newest);
  const visible =
    barShown &&
    (ui.show === "always" ||
      (ui.latest && newest) ||
      held ||
      (ui.show === "hover" && (over || tapped)));
  if (!barShown) return { barShown, visible, props: target };
  const props: ContextTargetProps = {
    ...target,
    // A bar that is not always drawn opens on focus, so the message must be reachable by Tab.
    ...(ui.show !== "always" ? { tabIndex: 0 } : {}),
    // A tap (a touch has no hover) opens the bar and the next tap closes it.
    ...(ui.show === "hover" ? { onClick: () => setTapped((was) => !was) } : {}),
    onHoverStart: (event: DirectStateEvent) => {
      // A finger hovers as it presses: a tall touch bar opening then would move the button from under it.
      setOver(!touch);
      target.onHoverStart?.(event);
    },
    onHoverEnd: () => {
      if (contextMenus.open.get() === undefined) setOver(false);
    },
    onFocusWithin: (event: DirectStateEvent) => {
      // A pointer focusing the bubble is a tap, which has its own toggle below.
      setHeld(event.focusVisible === true);
      target.onFocusWithin?.(event);
    },
    onBlurWithin: (event: DirectStateEvent) => {
      setHeld(false);
      target.onBlurWithin?.(event);
    },
  };
  return { barShown, visible, props };
}
