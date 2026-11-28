import { useState } from "react";
import type { DirectStateEvent } from "sytui";
import type { MessageActionsConfig } from "../../config/domains/message-actions.ts";
import type { ContextTargetProps } from "../context-menu/target.ts";

/**
 * Whether a message's action bar is drawn and shown, and the hover and focus handlers that decide
 * it, added to the message's context-menu target props. `eligible` is false for what carries no
 * bar (system lines, later pieces of a turn, a reply still streaming).
 */
export function useBarState(
  ui: MessageActionsConfig,
  eligible: boolean,
  target: ContextTargetProps,
): { readonly barShown: boolean; readonly visible: boolean; readonly props: ContextTargetProps } {
  const [over, setOver] = useState(false);
  const [held, setHeld] = useState(false);
  const barShown = ui.enabled && eligible;
  const visible = barShown && (ui.show === "always" || held || (ui.show === "hover" && over));
  if (!barShown) return { barShown, visible, props: target };
  const props: ContextTargetProps = {
    ...target,
    // A focus-only bar needs the message to take focus itself.
    ...(ui.show === "focus" ? { tabIndex: 0 } : {}),
    onHoverStart: (event: DirectStateEvent) => {
      setOver(true);
      target.onHoverStart?.(event);
    },
    onHoverEnd: () => setOver(false),
    onFocusWithin: (event: DirectStateEvent) => {
      setHeld(true);
      target.onFocusWithin?.(event);
    },
    onBlurWithin: (event: DirectStateEvent) => {
      setHeld(false);
      target.onBlurWithin?.(event);
    },
  };
  return { barShown, visible, props };
}
