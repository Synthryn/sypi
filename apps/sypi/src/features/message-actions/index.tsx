import type { Feature } from "../feature.ts";
import { ActionBar, type BarProps } from "./bar.tsx";

/**
 * A bar of actions under each message (copy, retry from here, fork from here, quote, pin), drawn
 * by the transcript in slot `message.actions` while the message is hovered or focused. The items
 * are the context menu's; `messageActions.*` decides which show and when.
 */
export const messageActionsFeature: Feature = {
  id: "message-actions",
  install({ slots, client }) {
    slots.declare("message.actions", ((props: BarProps) => (
      <ActionBar client={client} {...props} />
    )) as never);
    return () => undefined;
  },
};
