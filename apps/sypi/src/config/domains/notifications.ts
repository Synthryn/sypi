import {
  boolSetting,
  choiceSetting,
  intSetting,
  textSetting,
  type SettingDefinition,
  sensitive,
  type ReadSetting,
  capitalize,
} from "../registry.ts";

const NOTIFICATION_EVENTS = [
  "runFinished",
  "approval",
  "subscription",
  "error",
  "jobFinished",
  "question",
  "paneFinished",
  "planReady",
] as const;
export type NotificationEvent = (typeof NOTIFICATION_EVENTS)[number];
const NOTIFICATION_CHANNELS = ["terminal", "native", "ntfy", "bell"] as const;
export type NotificationChannel = (typeof NOTIFICATION_CHANNELS)[number];

const GROUP = "Notifications";
const ui = (label: string, tab = "Behaviour") => ({ tab, group: GROUP, label });
const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/u;

const EVENT_LABELS: Record<NotificationEvent, string> = {
  runFinished: "a run finishes",
  approval: "a tool needs approval",
  subscription: "a subscription pauses or resumes",
  error: "a run fails",
  jobFinished: "a background job ends",
  question: "the agent asks you a question",
  paneFinished: "a lazygit or Neovim pane program exits",
  planReady: "a plan is ready for your approval",
};
const TITLES: Record<NotificationEvent, readonly [string, string]> = {
  runFinished: ["SyPi: run {state}", "The agent's run {state}."],
  approval: ["SyPi: approval needed", "A tool is waiting for your answer."],
  subscription: ["SyPi: subscription {state}", "The provider usage window is {state}."],
  error: ["SyPi: run failed", "The run ended with an error."],
  jobFinished: [
    "SyPi: background job {state}",
    "A command the agent ran in the background {state}.",
  ],
  question: ["SyPi: question for you", "The agent is waiting for your answer."],
  paneFinished: ["SyPi: pane {state}", "A program in a pane {state}."],
  planReady: ["SyPi: plan ready", "The plan is waiting for your approval."],
};

const eventFlag = (event: NotificationEvent) =>
  boolSetting({
    id: `notifications.on${capitalize(event)}`,
    default: event !== "planReady",
    description: `Notify when ${EVENT_LABELS[event]}.`,
    ui: ui(`Notify when ${EVENT_LABELS[event]}`),
  });
const channelFlag = (channel: NotificationChannel, fallback: boolean, description: string) =>
  boolSetting({
    id: `notifications.channel${capitalize(channel)}`,
    default: fallback,
    description,
    ui: ui(`${channel} channel`),
  });
const eventText = (event: NotificationEvent, part: "title" | "body") =>
  textSetting({
    id: `notifications.text${capitalize(event)}${capitalize(part)}`,
    default: TITLES[event][part === "title" ? 0 : 1],
    description: `The ${part} of the ${event} notification; {state} is filled in for run, subscription, job and pane events. Never include secrets.`,
    ui: ui(`${event} ${part}`, "Labels"),
  });

const notificationsEnabled = boolSetting({
  id: "notifications.enabled",
  default: true,
  description: "Master switch for every notification channel.",
  ui: ui("Notifications"),
});
const notificationEvents = {
  runFinished: eventFlag("runFinished"),
  approval: eventFlag("approval"),
  subscription: eventFlag("subscription"),
  error: eventFlag("error"),
  jobFinished: eventFlag("jobFinished"),
  question: eventFlag("question"),
  paneFinished: eventFlag("paneFinished"),
  planReady: eventFlag("planReady"),
};
const notificationChannels = {
  terminal: channelFlag(
    "terminal",
    true,
    "Notify through the terminal (OSC 9, 99 or 777, whichever it reads); works over SSH and tmux.",
  ),
  native: channelFlag(
    "native",
    true,
    "Notify through the operating system (osascript or notify-send); only used when running locally.",
  ),
  ntfy: sensitive(channelFlag("ntfy", false, "Send a push message to the ntfy topic below.")),
  bell: channelFlag(
    "bell",
    false,
    "Ring the terminal bell for an approval, a question, a finished run or a failed one.",
  ),
};
const notificationsNativeAlways = boolSetting({
  id: "notifications.nativeAlways",
  default: false,
  description:
    "Raise the system and multiplexer messages even when the terminal already raised a notification.",
  ui: ui("Always use the system channel"),
});
const notificationsWhileFocused = boolSetting({
  id: "notifications.whileFocused",
  default: false,
  description:
    "Announce approvals, questions, finished and failed runs through the terminal also while it has the focus, for a screen reader.",
  ui: ui("Announce while focused"),
});
const eventTexts = Object.fromEntries(
  NOTIFICATION_EVENTS.map((event) => [
    event,
    { title: eventText(event, "title"), body: eventText(event, "body") },
  ]),
) as Record<NotificationEvent, Record<"title" | "body", SettingDefinition<string>>>;
const notificationMinRunSeconds = intSetting({
  id: "notifications.minRunSeconds",
  default: 10,
  min: 0,
  max: 86_400,
  description: "Runs shorter than this many seconds do not notify when they finish.",
  ui: ui("Shortest run that notifies (seconds)"),
});
const notificationQuietEnabled = boolSetting({
  id: "notifications.quietEnabled",
  default: false,
  description: "Hold every notification during the quiet hours.",
  ui: ui("Quiet hours"),
});
const notificationQuietFrom = textSetting({
  id: "notifications.quietFrom",
  default: "22:00",
  pattern: CLOCK,
  expect: "a 24-hour time such as 22:00",
  description: "Local time quiet hours begin.",
  ui: ui("Quiet from"),
});
const notificationQuietTo = textSetting({
  id: "notifications.quietTo",
  default: "07:00",
  pattern: CLOCK,
  expect: "a 24-hour time such as 07:00",
  description: "Local time quiet hours end; earlier than the start means overnight.",
  ui: ui("Quiet until"),
});
const notificationNtfyUrl = sensitive(
  textSetting({
    id: "notifications.ntfyUrl",
    default: "",
    empty: true,
    pattern: /^https?:\/\/[^\s/]+\/[^\s/]+\/?$/u,
    expect: "a topic URL such as https://ntfy.sh/my-topic, or empty",
    description: "The ntfy topic URL.",
    ui: ui("ntfy topic URL"),
  }),
);
const notificationNtfyTokenEnv = sensitive(
  textSetting({
    id: "notifications.ntfyTokenEnv",
    default: "SYPI_NTFY_TOKEN",
    empty: true,
    pattern: /^[A-Za-z_][A-Za-z0-9_]*$/u,
    expect: "an environment variable name",
    description:
      "Name of the environment variable holding the ntfy access token; the token itself never lives in settings.",
    ui: ui("ntfy token variable"),
  }),
);
const notificationNtfyPriority = choiceSetting({
  id: "notifications.ntfyPriority",
  default: "default",
  options: ["min", "low", "default", "high", "max"] as const,
  description: "ntfy message priority.",
  ui: ui("ntfy priority"),
});

export const NOTIFICATION_SETTINGS = [
  notificationsEnabled,
  ...Object.values(notificationEvents),
  ...Object.values(notificationChannels),
  notificationsNativeAlways,
  notificationsWhileFocused,
  notificationMinRunSeconds,
  notificationQuietEnabled,
  notificationQuietFrom,
  notificationQuietTo,
  notificationNtfyUrl,
  notificationNtfyTokenEnv,
  notificationNtfyPriority,
  ...Object.values(eventTexts).flatMap(({ title, body }) => [title, body]),
] as const;

export interface NotificationsConfig {
  readonly enabled: boolean;
  readonly events: Readonly<Record<NotificationEvent, boolean>>;
  readonly channels: Readonly<Record<NotificationChannel, boolean>>;
  readonly nativeAlways: boolean;
  readonly whileFocused: boolean;
  readonly minRunSeconds: number;
  readonly quiet: { readonly enabled: boolean; readonly from: string; readonly to: string };
  readonly ntfy: { readonly url: string; readonly tokenEnv: string; readonly priority: string };
  readonly text: Readonly<
    Record<NotificationEvent, { readonly title: string; readonly body: string }>
  >;
}

export function notificationsConfig(get: ReadSetting): NotificationsConfig {
  const text = (event: NotificationEvent) => ({
    title: get(eventTexts[event].title),
    body: get(eventTexts[event].body),
  });
  return {
    enabled: get(notificationsEnabled),
    events: {
      runFinished: get(notificationEvents.runFinished),
      approval: get(notificationEvents.approval),
      subscription: get(notificationEvents.subscription),
      error: get(notificationEvents.error),
      jobFinished: get(notificationEvents.jobFinished),
      question: get(notificationEvents.question),
      paneFinished: get(notificationEvents.paneFinished),
      planReady: get(notificationEvents.planReady),
    },
    channels: {
      terminal: get(notificationChannels.terminal),
      native: get(notificationChannels.native),
      ntfy: get(notificationChannels.ntfy),
      bell: get(notificationChannels.bell),
    },
    nativeAlways: get(notificationsNativeAlways),
    whileFocused: get(notificationsWhileFocused),
    minRunSeconds: get(notificationMinRunSeconds),
    quiet: {
      enabled: get(notificationQuietEnabled),
      from: get(notificationQuietFrom),
      to: get(notificationQuietTo),
    },
    ntfy: {
      url: get(notificationNtfyUrl),
      tokenEnv: get(notificationNtfyTokenEnv),
      priority: get(notificationNtfyPriority),
    },
    text: {
      runFinished: text("runFinished"),
      approval: text("approval"),
      subscription: text("subscription"),
      error: text("error"),
      jobFinished: text("jobFinished"),
      question: text("question"),
      paneFinished: text("paneFinished"),
      planReady: text("planReady"),
    },
  };
}
