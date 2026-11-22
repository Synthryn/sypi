import { intSetting, type SettingDefinition } from "../registry.ts";
import { textTable, textValues, type TextValues } from "../text-table.ts";

const UI = { tab: "Interface", group: "Older history" } as const;

const HISTORY_TEXT = textTable("history", UI, {
  gap: [
    "Earlier messages are not loaded; scroll down to load them",
    "Gap text",
    "Line between loaded older history and the live end where pages were dropped.",
  ],
  unavailable: [
    "Older history unavailable",
    "Unavailable notice",
    "Notice when the runtime cannot return older history.",
  ],
  start: [
    "Beginning of saved history",
    "Beginning notice",
    "Notice when there is nothing older to load.",
  ],
});

export const historyPageSize = intSetting({
  id: "history.pageSize",
  default: 8,
  min: 1,
  max: 8,
  description: "Messages asked for per page of older history (the runtime allows at most 8).",
  ui: { ...UI, label: "Page size" },
});
export const historyMaxPages = intSetting({
  id: "history.maxPages",
  default: 4,
  min: 1,
  max: 64,
  description: "Pages of older history kept at once; pages further away are dropped and reloaded.",
  ui: { ...UI, label: "Pages kept" },
});
export const historyTrigger = intSetting({
  id: "history.trigger",
  default: 1,
  min: 0,
  max: 50,
  description:
    "Messages from the top (or bottom) edge of loaded history at which the next page loads.",
  ui: { ...UI, label: "Load distance" },
});

export const HISTORY_SETTINGS = [
  ...Object.values(HISTORY_TEXT),
  historyPageSize,
  historyMaxPages,
  historyTrigger,
] as const;

export type HistoryConfig = TextValues<typeof HISTORY_TEXT> & {
  readonly pageSize: number;
  readonly maxPages: number;
  readonly trigger: number;
};

export function historyConfig(get: <T>(definition: SettingDefinition<T>) => T): HistoryConfig {
  return {
    ...textValues(HISTORY_TEXT, get),
    pageSize: get(historyPageSize),
    maxPages: get(historyMaxPages),
    trigger: get(historyTrigger),
  };
}
