import {
  boolSetting,
  choiceSetting,
  intSetting,
  textSetting,
  type SettingDefinition,
  type ReadSetting,
} from "../registry.ts";

const text = (key: string, value: string, label: string, description: string) =>
  textSetting({
    id: `queue.${key}`,
    default: value,
    description,
    ui: { tab: "Labels", group: "Message queue", label },
  });

const queueEnabled = boolSetting({
  id: "queue.enabled",
  default: true,
  description: "Show the messages waiting for the provider above the composer.",
  ui: { tab: "Appearance", group: "Message queue", label: "Show message queue" },
});
const queueCollapseBelow = intSetting({
  id: "queue.collapseBelowColumns",
  default: 60,
  min: 20,
  max: 400,
  description:
    "Below this many columns the queue shows only its count until expanded; 20 never collapses it on a normal terminal.",
  ui: { tab: "Appearance", group: "Message queue", label: "Collapse below (columns)" },
});
const queueTextMax = intSetting({
  id: "queue.textMaxChars",
  default: 80,
  min: 10,
  max: 200,
  description: "Characters of a queued message shown on its row; the rest is cut with an ellipsis.",
  ui: { tab: "Appearance", group: "Message queue", label: "Message text length" },
});
const queueSendMode = choiceSetting({
  id: "queue.sendMode",
  default: "queue",
  options: ["queue", "interrupt", "steer"] as const,
  description:
    "What Enter does with a message typed while the model is still answering: queue it to go after the answer, interrupt, which stops the answer and sends it now, or steer, which hands it to the running answer at its next step without stopping it.",
  ui: { tab: "Appearance", group: "Message queue", label: "Send while running" },
});
const queueTitle = text(
  "title",
  "Queue \u00b7 {count} items",
  "Title",
  "Heading of the queue; {count} is the number of waiting messages.",
);
const queueElsewhereTitle = text(
  "elsewhereTitle",
  "Queue \u00b7 waiting for another window or folder",
  "Title while another one runs",
  "Heading while the messages here wait for a run in another window or folder; {count} is the number of waiting messages.",
);
const queuePausedTitle = text(
  "pausedTitle",
  "Queue paused",
  "Paused title",
  "Banner while the runtime holds the queue back after a stop; {count} is filled in if used.",
);
const queueRow = text(
  "row",
  "{text}",
  "Row text",
  "One queued message next to its state badge; {index}, {state}, {profile} and {text} are filled in.",
);
const queueStateQueued = text("stateQueued", "queued", "Queued state", "Row state: waiting.");
const queueStateRunning = text(
  "stateRunning",
  "running",
  "Running state",
  "Row state: being answered now.",
);
const queueStateSuspended = text(
  "stateSuspended",
  "suspended",
  "Suspended state",
  "Row state: kept from an earlier session and not sent until resumed.",
);
const queueStatePaused = text(
  "statePaused",
  "paused",
  "Paused state",
  "Row state of a waiting message while the whole queue is paused.",
);
const queueRemoveLabel = text(
  "removeLabel",
  "Remove {index}",
  "Remove button",
  "Button that withdraws one message; {index} is its place, left out while only one message waits.",
);
const queueEditLabel = text(
  "editLabel",
  "Edit {index}",
  "Edit button",
  "Button that takes one waiting message back into the composer; {index} is its place, left out while only one message waits.",
);
const queueResumeLabel = text(
  "resumeLabel",
  "Resume {index}",
  "Resume button",
  "Button that re-admits one suspended message; {index} is its place, left out while only one message waits.",
);
const queueContinueLabel = text(
  "continueLabel",
  "Resume queue",
  "Resume queue button",
  "Button that lets a paused queue go on.",
);
const queueStopContinueLabel = text(
  "stopContinueLabel",
  "Stop and continue queue",
  "Stop and continue button",
  "Button that stops the running message and goes on with the next one.",
);
const queueExpandLabel = text(
  "expandLabel",
  "Expand queue",
  "Expand button",
  "Button that shows the rows of a collapsed queue.",
);
const queueCollapseLabel = text(
  "collapseLabel",
  "Collapse queue",
  "Collapse button",
  "Button that hides the rows of an expanded queue.",
);
const queueFailed = text(
  "failed",
  "Not done",
  "Failure prefix",
  "Prefix before the reason when the runtime refuses a queue request.",
);

export const QUEUE_SETTINGS: readonly SettingDefinition[] = [
  queueEnabled,
  queueCollapseBelow,
  queueTextMax,
  queueSendMode,
  queueTitle,
  queueElsewhereTitle,
  queuePausedTitle,
  queueRow,
  queueStateQueued,
  queueStateRunning,
  queueStateSuspended,
  queueStatePaused,
  queueRemoveLabel,
  queueEditLabel,
  queueResumeLabel,
  queueContinueLabel,
  queueStopContinueLabel,
  queueExpandLabel,
  queueCollapseLabel,
  queueFailed,
];

export interface QueueConfig {
  readonly enabled: boolean;
  readonly collapseBelowColumns: number;
  readonly textMaxChars: number;
  readonly sendMode: "queue" | "interrupt" | "steer";
  readonly title: string;
  readonly elsewhereTitle: string;
  readonly pausedTitle: string;
  readonly row: string;
  readonly states: {
    readonly queued: string;
    readonly running: string;
    readonly suspended: string;
    readonly paused: string;
  };
  readonly removeLabel: string;
  readonly editLabel: string;
  readonly resumeLabel: string;
  readonly continueLabel: string;
  readonly stopContinueLabel: string;
  readonly expandLabel: string;
  readonly collapseLabel: string;
  readonly failed: string;
}

export function queueConfig(get: ReadSetting): QueueConfig {
  return {
    enabled: get(queueEnabled),
    collapseBelowColumns: get(queueCollapseBelow),
    textMaxChars: get(queueTextMax),
    sendMode: get(queueSendMode),
    title: get(queueTitle),
    elsewhereTitle: get(queueElsewhereTitle),
    pausedTitle: get(queuePausedTitle),
    row: get(queueRow),
    states: {
      queued: get(queueStateQueued),
      running: get(queueStateRunning),
      suspended: get(queueStateSuspended),
      paused: get(queueStatePaused),
    },
    removeLabel: get(queueRemoveLabel),
    editLabel: get(queueEditLabel),
    resumeLabel: get(queueResumeLabel),
    continueLabel: get(queueContinueLabel),
    stopContinueLabel: get(queueStopContinueLabel),
    expandLabel: get(queueExpandLabel),
    collapseLabel: get(queueCollapseLabel),
    failed: get(queueFailed),
  };
}
