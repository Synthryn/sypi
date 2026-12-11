import {
  boolSetting,
  choiceSetting,
  intSetting,
  textSetting,
  type SettingDefinition,
} from "../registry.ts";
import { TODO_COLORS, type TodoColor } from "./todos.ts";

export const GOAL_STATUSES = ["active", "paused", "limited", "blocked", "complete"] as const;
export type GoalStatus = (typeof GOAL_STATUSES)[number];

const cap = (word: string): string => word.charAt(0).toUpperCase() + word.slice(1);

const text = (key: string, value: string, group: string, label: string, description: string) =>
  textSetting({
    id: `goal.${key}`,
    default: value,
    empty: true,
    description,
    ui: { tab: "Labels", group, label },
  });

const goalEnabled = boolSetting({
  id: "goal.enabled",
  default: true,
  description: "Show the goal card while the session has a goal.",
  ui: { tab: "Appearance", group: "Goal", label: "Show goal card" },
});
const goalAutoStart = boolSetting({
  id: "goal.autoStart",
  default: true,
  description:
    "Send the kick-off message right after a goal starts or resumes, so the agent begins at once.",
  ui: { tab: "Appearance", group: "Goal", label: "Start working at once" },
});
const goalStatusSegment = boolSetting({
  id: "goal.statusSegment",
  default: false,
  description:
    "Show the goal in the status line while the session has one. The segment is named `goal`; list it in a status line group to place it.",
  ui: { tab: "Appearance", group: "Goal", label: "Status line segment" },
});
const goalSegmentFormat = text(
  "segmentFormat",
  "{label} \u00b7 {spend}",
  "Goal",
  "Segment format",
  "Goal status segment; {label} (the status word) and {spend} (the budget line) are replaced.",
);
const goalKickoff = text(
  "kickoff",
  "Work on the goal now.",
  "Goal",
  "Kick-off message",
  "What is sent to the agent when a goal starts or resumes; the goal itself rides along with every request.",
);
const goalTitle = text("title", "Goal", "Goal", "Title", "Heading of the goal card.");
const goalShowNote = boolSetting({
  id: "goal.showNote",
  default: true,
  description: "Show the latest progress note under the objective.",
  ui: { tab: "Appearance", group: "Goal", label: "Show progress note" },
});
const goalBarWidth = intSetting({
  id: "goal.barWidth",
  default: 12,
  min: 0,
  max: 60,
  description: "Cells of the progress bar when the goal knows its total; 0 hides the bar.",
  ui: { tab: "Appearance", group: "Goal", label: "Progress bar width" },
});
const goalBarFilled = text("barFilled", "\u2588", "Goal", "Bar filled", "Filled bar cell.");
const goalBarEmpty = text("barEmpty", "\u2591", "Goal", "Bar empty", "Empty bar cell.");
const goalStepsLabel = text(
  "stepsLabel",
  "{step} turns",
  "Goal",
  "Turns",
  "Turns the goal has run on its own; {step} is replaced.",
);
const goalBudgetLabel = text(
  "budgetLabel",
  "{used} of {budget} tokens \u00b7 {left} left",
  "Goal",
  "Budget",
  "Spend when the goal has a token budget; {used}, {budget} and {left} are replaced.",
);
const goalUsedLabel = text(
  "usedLabel",
  "{used} tokens",
  "Goal",
  "Spend",
  "Spend when the goal has no budget; {used} is replaced.",
);
const goalElapsedLabel = text(
  "elapsedLabel",
  "{time} active",
  "Goal",
  "Time",
  "Time the goal has been active; {time} is replaced.",
);
const goalResumeLabel = text("resumeLabel", "Resume", "Goal", "Resume button", "Label.");
const goalPauseLabel = text("pauseLabel", "Pause", "Goal", "Pause button", "Label.");
const goalCompleteLabel = text("completeLabel", "Done", "Goal", "Complete button", "Label.");

const DEFAULT_GLYPHS: Record<GoalStatus, string> = {
  active: "\u25ba",
  paused: "\u2016",
  limited: "\u25d0",
  blocked: "!",
  complete: "\u25cf",
};
const DEFAULT_COLORS: Record<GoalStatus, TodoColor> = {
  active: "accent",
  paused: "warning",
  limited: "warning",
  blocked: "danger",
  complete: "success",
};
const DEFAULT_LABELS: Record<GoalStatus, string> = {
  active: "Active",
  paused: "Paused",
  limited: "Budget spent",
  blocked: "Needs you",
  complete: "Complete",
};

const perStatus = <T>(
  make: (status: GoalStatus) => SettingDefinition<T>,
): Record<GoalStatus, SettingDefinition<T>> => ({
  active: make("active"),
  paused: make("paused"),
  limited: make("limited"),
  blocked: make("blocked"),
  complete: make("complete"),
});

const goalStatusLabels = perStatus((status) =>
  text(
    `label${cap(status)}`,
    DEFAULT_LABELS[status],
    "Goal",
    `${cap(status)} label`,
    `Word for a ${status} goal.`,
  ),
);
const goalStatusGlyphs = perStatus((status) =>
  text(
    `glyph${cap(status)}`,
    DEFAULT_GLYPHS[status],
    "Goal",
    `${cap(status)} marker`,
    `Marker in front of a ${status} goal.`,
  ),
);
const goalStatusColors = perStatus((status) =>
  choiceSetting({
    id: `goal.color${cap(status)}`,
    default: DEFAULT_COLORS[status],
    options: TODO_COLORS,
    description: `Theme colour of a ${status} goal.`,
    ui: { tab: "Appearance", group: "Goal", label: `${cap(status)} colour` },
  }),
);

export const GOAL_SETTINGS = [
  goalEnabled,
  goalAutoStart,
  goalStatusSegment,
  goalSegmentFormat,
  goalKickoff,
  goalTitle,
  goalShowNote,
  goalBarWidth,
  goalBarFilled,
  goalBarEmpty,
  goalStepsLabel,
  goalBudgetLabel,
  goalUsedLabel,
  goalElapsedLabel,
  goalResumeLabel,
  goalPauseLabel,
  goalCompleteLabel,
  ...Object.values(goalStatusLabels),
  ...Object.values(goalStatusGlyphs),
  ...Object.values(goalStatusColors),
] as const;

export interface GoalConfig {
  readonly enabled: boolean;
  readonly autoStart: boolean;
  readonly statusSegment: boolean;
  readonly segmentFormat: string;
  readonly kickoff: string;
  readonly title: string;
  readonly showNote: boolean;
  readonly bar: { readonly width: number; readonly filled: string; readonly empty: string };
  readonly stepsLabel: string;
  readonly budgetLabel: string;
  readonly usedLabel: string;
  readonly elapsedLabel: string;
  readonly resumeLabel: string;
  readonly pauseLabel: string;
  readonly completeLabel: string;
  readonly labels: Readonly<Record<GoalStatus, string>>;
  readonly glyphs: Readonly<Record<GoalStatus, string>>;
  readonly colors: Readonly<Record<GoalStatus, TodoColor>>;
}

export function goalConfig(get: <T>(definition: SettingDefinition<T>) => T): GoalConfig {
  const each = <T>(table: Record<GoalStatus, SettingDefinition<T>>): Record<GoalStatus, T> => ({
    active: get(table.active),
    paused: get(table.paused),
    limited: get(table.limited),
    blocked: get(table.blocked),
    complete: get(table.complete),
  });
  return {
    enabled: get(goalEnabled),
    autoStart: get(goalAutoStart),
    statusSegment: get(goalStatusSegment),
    segmentFormat: get(goalSegmentFormat),
    kickoff: get(goalKickoff),
    title: get(goalTitle),
    showNote: get(goalShowNote),
    bar: { width: get(goalBarWidth), filled: get(goalBarFilled), empty: get(goalBarEmpty) },
    stepsLabel: get(goalStepsLabel),
    budgetLabel: get(goalBudgetLabel),
    usedLabel: get(goalUsedLabel),
    elapsedLabel: get(goalElapsedLabel),
    resumeLabel: get(goalResumeLabel),
    pauseLabel: get(goalPauseLabel),
    completeLabel: get(goalCompleteLabel),
    labels: each(goalStatusLabels),
    glyphs: each(goalStatusGlyphs),
    colors: each(goalStatusColors),
  };
}
