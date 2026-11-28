import { boolSetting, intSetting, textSetting, type SettingDefinition } from "../registry.ts";
import { textTable, textValues, type TextValues } from "../text-table.ts";

const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/u;
const ui = (label: string) => ({ tab: "Interface", group: "Notification center", label });

export const centerEnabled = boolSetting({
  id: "center.enabled",
  default: true,
  description:
    "Keep every toast and notification in a history you can open with /notifications; off keeps nothing and hides the unread badge.",
  ui: ui("Notification center"),
});
export const centerLimit = intSetting({
  id: "center.limit",
  default: 200,
  min: 10,
  max: 5000,
  description: "Notifications the history keeps; the oldest go first.",
  ui: ui("History size"),
});
export const centerBadge = boolSetting({
  id: "center.showBadge",
  default: true,
  description: "Show the number of unread notifications in the status line.",
  ui: ui("Unread badge"),
});
export const centerReadOnClose = boolSetting({
  id: "center.readOnClose",
  default: true,
  description: "Mark everything read when the panel closes; off leaves that to Mark all read.",
  ui: ui("Mark read on close"),
});
export const centerRows = intSetting({
  id: "center.rows",
  default: 60,
  min: 5,
  max: 500,
  description: "Newest notifications the panel lists at once; older ones stay in the history.",
  ui: ui("Rows in the panel"),
});
export const centerWidth = intSetting({
  id: "center.width",
  default: 90,
  min: 40,
  max: 200,
  description: "Width of the notification panel, in cells.",
  ui: ui("Panel width"),
});
export const centerKey = textSetting({
  id: "center.key",
  default: "alt+n",
  description: "Opens the notification center. Takes effect after a restart.",
  ui: { tab: "Keys", group: "Global", label: "Notification center" },
  hot: false,
});
export const centerDndStart = boolSetting({
  id: "center.dndOnStart",
  default: false,
  description: "Start with do-not-disturb on: toasts stay out of the way, the history still fills.",
  ui: ui("Do not disturb at start"),
});
export const centerScheduleOn = boolSetting({
  id: "center.scheduleEnabled",
  default: false,
  description: "Turn do-not-disturb on by itself between the two times below, every day.",
  ui: ui("Do-not-disturb schedule"),
});
export const centerScheduleFrom = textSetting({
  id: "center.scheduleFrom",
  default: "22:00",
  pattern: CLOCK,
  expect: "a 24-hour time such as 22:00",
  description: "Local time the scheduled do-not-disturb begins.",
  ui: ui("Do not disturb from"),
});
export const centerScheduleTo = textSetting({
  id: "center.scheduleTo",
  default: "07:00",
  pattern: CLOCK,
  expect: "a 24-hour time such as 07:00",
  description: "Local time it ends; earlier than the start means overnight.",
  ui: ui("Do not disturb until"),
});

const TEXT = textTable(
  "center",
  { tab: "Text", group: "Notification center" },
  {
    title: ["Notifications", "Title", "Heading of the notification panel."],
    empty: ["Nothing here yet", "Empty", "Shown when the history (or the filtered view) is empty."],
    badge: [
      "{n} new",
      "Badge",
      "Status line text while notifications are unread; {n} is how many. Empty hides it.",
    ],
    dndBadge: [
      "do not disturb",
      "Do-not-disturb badge",
      "Status line text while do-not-disturb is on. Empty hides it.",
    ],
    dndOn: [
      "Do not disturb is on",
      "Do-not-disturb on toast",
      "Toast when toggled on. Empty shows none.",
    ],
    dndOff: [
      "Do not disturb is off",
      "Do-not-disturb off toast",
      "Toast when toggled off. Empty shows none.",
    ],
    disabled: [
      "The notification center is off",
      "Off message",
      "Said when a command needs the center while it is off.",
    ],
    today: ["Today", "Today", "Day heading for today."],
    yesterday: ["Yesterday", "Yesterday", "Day heading for yesterday."],
    allSources: ["All sources", "All sources", "Source filter while it shows everything."],
    allSeverities: [
      "All severities",
      "All severities",
      "Severity filter while it shows everything.",
    ],
    sourceLabel: ["Source", "Source filter label", "Label of the source filter button."],
    severityLabel: ["Severity", "Severity filter label", "Label of the severity filter button."],
    markRead: ["Mark all read", "Mark read button", "Marks every notification read."],
    clear: ["Clear", "Clear button", "Removes the listed notifications from the history."],
    close: ["Close", "Close button", "Closes the panel."],
    dndButton: [
      "Do not disturb",
      "Do-not-disturb button",
      "Toggles do-not-disturb from the panel.",
    ],
    older: [
      "\u2026 {n} older",
      "Older line",
      "Line after the listed rows; {n} is how many are not shown.",
    ],
    sourceRun: ["Run", "Run source", "Name of notifications about a run ending."],
    sourceApproval: [
      "Approval",
      "Approval source",
      "Name of notifications about an approval waiting.",
    ],
    sourceJob: ["Job", "Job source", "Name of notifications about background jobs."],
    sourcePlugin: ["Plugin", "Plugin source", "Name of notifications from packages."],
    sourceSystem: ["System", "System source", "Name of notifications from the client itself."],
    sourceSubscription: [
      "Subscription",
      "Subscription source",
      "Name of notifications about provider usage windows.",
    ],
    iconRun: ["\u25b6", "Run icon", "Mark before a run notification."],
    iconApproval: ["\u25c7", "Approval icon", "Mark before an approval notification."],
    iconJob: ["\u2699", "Job icon", "Mark before a job notification."],
    iconPlugin: ["\u25a3", "Plugin icon", "Mark before a package notification."],
    iconSystem: ["\u2022", "System icon", "Mark before a client notification."],
    iconSubscription: ["\u231b", "Subscription icon", "Mark before a subscription notification."],
    unreadMark: ["\u25cf", "Unread mark", "Drawn on a notification you have not seen."],
    openSession: ["Open session", "Open session action", "Button on a run notification."],
    viewApproval: ["View approval", "View approval action", "Button on an approval notification."],
    openJob: ["Open job", "Open job action", "Button on a job notification."],
    open: ["Open", "Open action", "Button on a notification whose click runs something else."],
    search: ["Search notifications", "Search placeholder", "Hint in the panel's search box."],
  },
);

export const CENTER_SETTINGS = [
  centerEnabled,
  centerLimit,
  centerBadge,
  centerReadOnClose,
  centerRows,
  centerWidth,
  centerKey,
  centerDndStart,
  centerScheduleOn,
  centerScheduleFrom,
  centerScheduleTo,
  ...Object.values(TEXT),
] as const;

export type CenterConfig = TextValues<typeof TEXT> & {
  readonly enabled: boolean;
  readonly limit: number;
  readonly showBadge: boolean;
  readonly readOnClose: boolean;
  readonly rows: number;
  readonly width: number;
  readonly key: string;
  readonly dndOnStart: boolean;
  readonly schedule: { readonly enabled: boolean; readonly from: string; readonly to: string };
};

export function centerConfig(get: <T>(definition: SettingDefinition<T>) => T): CenterConfig {
  return {
    ...textValues(TEXT, get),
    enabled: get(centerEnabled),
    limit: get(centerLimit),
    showBadge: get(centerBadge),
    readOnClose: get(centerReadOnClose),
    rows: get(centerRows),
    width: get(centerWidth),
    key: get(centerKey),
    dndOnStart: get(centerDndStart),
    schedule: {
      enabled: get(centerScheduleOn),
      from: get(centerScheduleFrom),
      to: get(centerScheduleTo),
    },
  };
}
