import {
  boolSetting,
  choiceSetting,
  textSetting,
  type SettingDefinition,
  type ReadSetting,
} from "../registry.ts";
import { textTable, textValues, type TextValues } from "../text-table.ts";
import { touch } from "./ui.ts";

const UI = { tab: "Interface", group: "Message actions" } as const;

const enabled = boolSetting({
  id: "messageActions.enabled",
  default: true,
  description:
    "Show a small bar of actions under each message (copy, retry, fork, quote, pin). Off removes the bar; the right-click menu stays.",
  ui: { ...UI, label: "Message action bar" },
});
const show = choiceSetting({
  id: "messageActions.show",
  default: "hover",
  options: ["hover", "focus", "always"] as const,
  description:
    "When the bar shows: hover (while the pointer is over the message, it has keyboard focus, or it was tapped), focus (only while the message has keyboard focus) or always. Unless always, Tab stops on each message.",
  ui: { ...UI, label: "Show the bar" },
});
const latest = boolSetting({
  id: "messageActions.latest",
  default: false,
  description:
    "Keep the bar of the newest reply showing, whatever else is hovered, so the usual action is one tap away. Older replies still show theirs on hover, focus or a tap.",
  ui: { ...UI, label: "Always show on the newest reply" },
});
const items = textSetting({
  id: "messageActions.items",
  default:
    "message.copyText,message.copyMarkdown,message.retry,message.fork,message.quote,message.annotate,message.pin",
  empty: true,
  description:
    "Which actions the bar offers and in what order, as a comma-separated list of menu item ids: message.copyText, message.copyMarkdown, message.retry, message.fork, message.quote, message.edit, message.annotate, message.pin, or the id of an item a package adds to messages. An action that does not apply to a message is left out of its bar.",
  ui: { ...UI, label: "Actions" },
});
const align = choiceSetting({
  id: "messageActions.align",
  default: "message",
  options: ["message", "start", "end"] as const,
  description:
    "Which side the bar sits on: message (under a message of yours on the right, under a reply on the left), start (always left) or end (always right).",
  ui: { ...UI, label: "Bar side" },
});
const reserveRow = boolSetting({
  id: "messageActions.reserveRow",
  default: true,
  description:
    "Keep the bar's row free while it is hidden so the transcript does not jump when it appears. Off uses no space until the bar shows.",
  ui: { ...UI, label: "Reserve the bar's row" },
});

const TEXT = textTable("messageActions", UI, {
  ariaLabel: ["Message actions", "Bar name", "Accessible name of the bar."],
  copyText: ["Copy", "Copy button", "Button that copies the message as plain text."],
  copyMarkdown: [
    "Markdown",
    "Copy Markdown button",
    "Button that copies the message source as written.",
  ],
  retry: ["Retry", "Retry button", "Button that sends the request this message answers again."],
  fork: ["Fork", "Fork button", "Button that starts a new session ending at this message."],
  quote: ["Quote", "Quote button", "Button that adds the message to the prompt as a quotation."],
  edit: ["Edit", "Edit button", "Button that puts one of your messages back in the prompt."],
  pin: ["Pin", "Pin button", "Button that pins the message."],
  unpin: ["Unpin", "Unpin button", "Button that unpins a pinned message."],
});

export const MESSAGE_ACTIONS_SETTINGS: readonly SettingDefinition[] = [
  enabled,
  show,
  latest,
  items,
  align,
  reserveRow,
  ...Object.values(TEXT),
];

export interface MessageActionsConfig extends TextValues<typeof TEXT> {
  readonly enabled: boolean;
  readonly show: "hover" | "focus" | "always";
  readonly latest: boolean;
  readonly items: string;
  readonly align: "message" | "start" | "end";
  readonly reserveRow: boolean;
}

export function messageActionsConfig(get: ReadSetting): MessageActionsConfig {
  return {
    ...textValues(TEXT, get),
    enabled: get(enabled),
    show: get(show),
    latest: get(latest) || get(touch),
    items: get(items),
    align: get(align),
    reserveRow: get(reserveRow),
  };
}
