import {
  boolSetting,
  choiceSetting,
  intSetting,
  textSetting,
  type SettingDefinition,
} from "../registry.ts";
import { TODO_COLORS, type TodoColor } from "./todos.ts";

export const GOAL_STATUSES = ["active", "paused", "complete"] as const;
export type GoalStatus = (typeof GOAL_STATUSES)[number];

const cap = (word: string): string => word.charAt(0).toUpperCase() + word.slice(1);

const text = (key: string, value: string, group: string, label: string, description: string) =>
  textSetting({
    id: `goal.${key}`,
    default: value,
    empty: true,
    description,
    ui: { tab: "Text", group, label },
  });

export const goalEnabled = boolSetting({
  id: "goal.enabled",
  default: true,
  description: "Show the goal card while the session has a goal.",
  ui: { tab: "Appearance", group: "Goal", label: "Show goal card" },
});
export const goalTitle = text("title", "Goal", "Goal", "Title", "Heading of the goal card.");
export const goalShowNote = boolSetting({
  id: "goal.showNote",
  default: true,
  description: "Show the latest progress note under the objective.",
  ui: { tab: "Appearance", group: "Goal", label: "Show progress note" },
});
export const goalBarWidth = intSetting({
  id: "goal.barWidth",
  default: 12,
  min: 0,
  max: 60,
  description: "Cells of the progress bar when the goal knows its total; 0 hides the bar.",
  ui: { tab: "Appearance", group: "Goal", label: "Progress bar width" },
});
export const goalBarFilled = text("barFilled", "\u2588", "Goal", "Bar filled", "Filled bar cell.");
export const goalBarEmpty = text("barEmpty", "\u2591", "Goal", "Bar empty", "Empty bar cell.");
export const goalStepsLabel = text(
  "stepsLabel",
  "{step} steps",
  "Goal",
  "Steps",
  "Progress when the total is unknown; {step} is replaced.",
);
export const goalProgressLabel = text(
  "progressLabel",
  "{step}/{total} steps",
  "Goal",
  "Progress",
  "Progress when the total is known; {step} and {total} are replaced.",
);
export const goalResumeLabel = text("resumeLabel", "Resume", "Goal", "Resume button", "Label.");
export const goalPauseLabel = text("pauseLabel", "Pause", "Goal", "Pause button", "Label.");

const DEFAULT_GLYPHS: Record<GoalStatus, string> = {
  active: "\u25ba",
  paused: "\u2016",
  complete: "\u25cf",
};
const DEFAULT_COLORS: Record<GoalStatus, TodoColor> = {
  active: "accent",
  paused: "warning",
  complete: "success",
};

const perStatus = <T>(
  make: (status: GoalStatus) => SettingDefinition<T>,
): Record<GoalStatus, SettingDefinition<T>> => ({
  active: make("active"),
  paused: make("paused"),
  complete: make("complete"),
});

export const goalStatusLabels = perStatus((status) =>
  text(
    `label${cap(status)}`,
    cap(status),
    "Goal",
    `${cap(status)} label`,
    `Word for a ${status} goal.`,
  ),
);
export const goalStatusGlyphs = perStatus((status) =>
  text(
    `glyph${cap(status)}`,
    DEFAULT_GLYPHS[status],
    "Goal",
    `${cap(status)} marker`,
    `Marker in front of a ${status} goal.`,
  ),
);
export const goalStatusColors = perStatus((status) =>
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
  goalTitle,
  goalShowNote,
  goalBarWidth,
  goalBarFilled,
  goalBarEmpty,
  goalStepsLabel,
  goalProgressLabel,
  goalResumeLabel,
  goalPauseLabel,
  ...Object.values(goalStatusLabels),
  ...Object.values(goalStatusGlyphs),
  ...Object.values(goalStatusColors),
] as const;

export interface GoalConfig {
  readonly enabled: boolean;
  readonly title: string;
  readonly showNote: boolean;
  readonly bar: { readonly width: number; readonly filled: string; readonly empty: string };
  readonly stepsLabel: string;
  readonly progressLabel: string;
  readonly resumeLabel: string;
  readonly pauseLabel: string;
  readonly labels: Readonly<Record<GoalStatus, string>>;
  readonly glyphs: Readonly<Record<GoalStatus, string>>;
  readonly colors: Readonly<Record<GoalStatus, TodoColor>>;
}

export function goalConfig(get: <T>(definition: SettingDefinition<T>) => T): GoalConfig {
  const each = <T>(table: Record<GoalStatus, SettingDefinition<T>>): Record<GoalStatus, T> => ({
    active: get(table.active),
    paused: get(table.paused),
    complete: get(table.complete),
  });
  return {
    enabled: get(goalEnabled),
    title: get(goalTitle),
    showNote: get(goalShowNote),
    bar: { width: get(goalBarWidth), filled: get(goalBarFilled), empty: get(goalBarEmpty) },
    stepsLabel: get(goalStepsLabel),
    progressLabel: get(goalProgressLabel),
    resumeLabel: get(goalResumeLabel),
    pauseLabel: get(goalPauseLabel),
    labels: each(goalStatusLabels),
    glyphs: each(goalStatusGlyphs),
    colors: each(goalStatusColors),
  };
}
