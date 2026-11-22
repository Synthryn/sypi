import { boolSetting, intSetting, textSetting, type SettingDefinition } from "../registry.ts";

const text = (key: string, value: string, label: string, description: string) =>
  textSetting({
    id: `queue.${key}`,
    default: value,
    description,
    ui: { tab: "Text", group: "Message queue", label },
  });

export const queueEnabled = boolSetting({
  id: "queue.enabled",
  default: true,
  description: "Show the messages waiting for the provider above the composer.",
  ui: { tab: "Appearance", group: "Message queue", label: "Show message queue" },
});
export const queueCollapseBelow = intSetting({
  id: "queue.collapseBelowColumns",
  default: 60,
  min: 20,
  max: 400,
  description:
    "Below this many columns the queue shows only its count until expanded; 20 never collapses it on a normal terminal.",
  ui: { tab: "Appearance", group: "Message queue", label: "Collapse below (columns)" },
});
export const queueTextMax = intSetting({
  id: "queue.textMaxChars",
  default: 80,
  min: 10,
  max: 200,
  description: "Characters of a queued message shown on its row; the rest is cut with an ellipsis.",
  ui: { tab: "Appearance", group: "Message queue", label: "Message text length" },
});
export const queueTitle = text(
  "title",
  "Queue \u00b7 {count} items",
  "Title",
  "Heading of the queue; {count} is the number of waiting messages.",
);
export const queuePausedTitle = text(
  "pausedTitle",
  "Queue PAUSED \u00b7 {count} items",
  "Paused title",
  "Heading while the runtime holds the queue back after a stop; {count} is filled in.",
);
export const queueRow = text(
  "row",
  "{index}. {state} \u00b7 {profile} \u00b7 {text}",
  "Row text",
  "One queued message; {index}, {state}, {profile} and {text} are filled in.",
);
export const queueStateQueued = text(
  "stateQueued",
  "queued",
  "Queued state",
  "Row state: waiting.",
);
export const queueStateRunning = text(
  "stateRunning",
  "running",
  "Running state",
  "Row state: being answered now.",
);
export const queueStateSuspended = text(
  "stateSuspended",
  "suspended",
  "Suspended state",
  "Row state: kept from an earlier session and not sent until resumed.",
);
export const queueStatePaused = text(
  "statePaused",
  "paused",
  "Paused state",
  "Row state of a waiting message while the whole queue is paused.",
);
export const queueRemoveLabel = text(
  "removeLabel",
  "Remove {index}",
  "Remove button",
  "Button that withdraws one message; {index} is its place.",
);
export const queueResumeLabel = text(
  "resumeLabel",
  "Resume {index}",
  "Resume button",
  "Button that re-admits one suspended message; {index} is its place.",
);
export const queueContinueLabel = text(
  "continueLabel",
  "Resume queue",
  "Resume queue button",
  "Button that lets a paused queue go on.",
);
export const queueStopContinueLabel = text(
  "stopContinueLabel",
  "Stop and continue queue",
  "Stop and continue button",
  "Button that stops the running message and goes on with the next one.",
);
export const queueExpandLabel = text(
  "expandLabel",
  "Expand queue",
  "Expand button",
  "Button that shows the rows of a collapsed queue.",
);
export const queueCollapseLabel = text(
  "collapseLabel",
  "Collapse queue",
  "Collapse button",
  "Button that hides the rows of an expanded queue.",
);
export const queueFailed = text(
  "failed",
  "Not done",
  "Failure prefix",
  "Prefix before the reason when the runtime refuses a queue request.",
);

export const QUEUE_SETTINGS: readonly SettingDefinition[] = [
  queueEnabled,
  queueCollapseBelow,
  queueTextMax,
  queueTitle,
  queuePausedTitle,
  queueRow,
  queueStateQueued,
  queueStateRunning,
  queueStateSuspended,
  queueStatePaused,
  queueRemoveLabel,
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
  readonly title: string;
  readonly pausedTitle: string;
  readonly row: string;
  readonly states: {
    readonly queued: string;
    readonly running: string;
    readonly suspended: string;
    readonly paused: string;
  };
  readonly removeLabel: string;
  readonly resumeLabel: string;
  readonly continueLabel: string;
  readonly stopContinueLabel: string;
  readonly expandLabel: string;
  readonly collapseLabel: string;
  readonly failed: string;
}

type Get = <T>(definition: SettingDefinition<T>) => T;

export function queueConfig(get: Get): QueueConfig {
  return {
    enabled: get(queueEnabled),
    collapseBelowColumns: get(queueCollapseBelow),
    textMaxChars: get(queueTextMax),
    title: get(queueTitle),
    pausedTitle: get(queuePausedTitle),
    row: get(queueRow),
    states: {
      queued: get(queueStateQueued),
      running: get(queueStateRunning),
      suspended: get(queueStateSuspended),
      paused: get(queueStatePaused),
    },
    removeLabel: get(queueRemoveLabel),
    resumeLabel: get(queueResumeLabel),
    continueLabel: get(queueContinueLabel),
    stopContinueLabel: get(queueStopContinueLabel),
    expandLabel: get(queueExpandLabel),
    collapseLabel: get(queueCollapseLabel),
    failed: get(queueFailed),
  };
}
