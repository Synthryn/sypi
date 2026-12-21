import type { SettingDefinition } from "../registry.ts";
import { textTable, textValues, type TextValues } from "../text-table.ts";

const USAGE_TEXT = textTable(
  "usage",
  { group: "Usage" },
  {
    title: ["Usage", "Title", "Heading of the usage and context view."],
    sessionHeading: ["This session", "Session heading", "Heading over the token and cost totals."],
    contextHeading: ["Context window", "Context heading", "Heading over the context readback."],
    requests: ["{count} requests", "Requests", "How many requests the totals cover; {count}."],
    input: ["Input tokens", "Input row", "Label of the input token total."],
    output: ["Output tokens", "Output row", "Label of the output token total."],
    cost: ["Cost", "Cost row", "Label of the cost total."],
    costFormat: ["${value}", "Cost format", "How a cost is written; {value} is US dollars."],
    used: ["Last request", "Context row", "Label of the latest request's size."],
    window: ["Window allows", "Window row", "Label of the input the window allows."],
    share: ["Share used", "Share row", "Label of the share of the window in use."],
    toolsHeading: ["Tools", "Tools heading", "Heading over the tool definition costs."],
    toolsTotal: ["Total", "Tools total", "Label of the summed tool cost."],
    nameOnly: ["name only", "Name-only tag", "Tag of a tool whose cost counts only its name."],
    toolsNote: [
      "Estimates at about four bytes a token; plugin and MCP tools are sized by name only.",
      "Tools note",
      "Explains how the tool costs are worked out.",
    ],
    known: ["known", "Known tag", "Tag of a number the provider reported."],
    estimated: ["estimated", "Estimated tag", "Tag of a number the runtime worked out."],
    unavailable: ["unavailable", "Unavailable tag", "Tag of a number nobody reported."],
    missing: ["n/a", "Missing value", "Written in place of a number that is unavailable."],
    loading: ["Reading usage", "Loading", "Shown while the runtime is asked."],
    noSession: ["No session is open", "No session", "Shown when there is nothing to total."],
    unsupported: [
      "This runtime does not report usage",
      "Unsupported",
      "Shown when the runtime offers no usage readback.",
    ],
    noContext: [
      "No request measured yet",
      "No context",
      "Shown before the runtime measured any request.",
    ],
    close: ["Close", "Close button", "Label of the button that closes the usage view."],
    hints: ["Esc close", "Hints", "Key hints at the bottom of the usage view."],
  },
);

export const USAGE_SETTINGS = Object.values(USAGE_TEXT);

export type UsageConfig = TextValues<typeof USAGE_TEXT>;

export function usageConfig(get: <T>(definition: SettingDefinition<T>) => T): UsageConfig {
  return textValues(USAGE_TEXT, get);
}
