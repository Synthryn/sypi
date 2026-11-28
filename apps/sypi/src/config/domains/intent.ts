import {
  boolSetting,
  choiceSetting,
  intSetting,
  textSetting,
  type SettingDefinition,
} from "../registry.ts";
import { graphemes } from "../../text/graphemes.ts";

const text = (key: string, value: string, description: string, label: string) =>
  textSetting({
    id: `intent.${key}`,
    default: value,
    empty: true,
    description,
    ui: { tab: "Text", group: "Activity line", label },
  });

export const intentEnabled = boolSetting({
  id: "intent.enabled",
  default: true,
  description: "Show what the agent is doing above the composer.",
  ui: { tab: "Appearance", group: "Activity line", label: "Show activity line" },
});
export const intentSpinner = text(
  "spinner",
  "\u280b\u2819\u2839\u2838\u283c\u2834\u2826\u2827\u2807\u280f",
  "Spinner frames, one character each; empty draws no spinner.",
  "Spinner frames",
);
/** The frames of each preset style; `frames` draws the characters of "Spinner frames". */
const SPINNER_STYLES = {
  dots: "\u280b\u2819\u2839\u2838\u283c\u2834\u2826\u2827\u2807\u280f",
  line: "-\\|/",
  pulse: "\u00b7\u2022\u25cf\u2022",
  gem: "\u25c7\u25c8\u25c6\u25c8",
} as const;
export const intentSpinnerStyle = choiceSetting({
  id: "intent.spinnerStyle",
  default: "frames",
  options: ["frames", "dots", "line", "pulse", "gem"] as const,
  description:
    "The spinner's look: a ready-made style, or frames to draw the characters of Spinner frames.",
  ui: { tab: "Appearance", group: "Activity line", label: "Spinner style" },
});
export const intentSpinnerMs = intSetting({
  id: "intent.spinnerMs",
  default: 80,
  min: 40,
  max: 2000,
  description: "Milliseconds between spinner frames.",
  ui: { tab: "Appearance", group: "Activity line", label: "Spinner interval" },
});
export const intentWorking = text(
  "working",
  "working",
  "Shown while a run is active and no intent or tool is known.",
  "Working label",
);
export const intentSeparator = text(
  "separator",
  "  \u00b7  ",
  "Between the intent and the running tool.",
  "Separator",
);
export const intentUnitSeconds = text("unitSeconds", "s", "Unit after seconds.", "Seconds unit");
export const intentUnitMinutes = text("unitMinutes", "m", "Unit after minutes.", "Minutes unit");

export const intentHiddenTools = text(
  "hiddenTools",
  "mcp-tool,plugin-tool,tool",
  "Tool names the activity line leaves out, as a comma-separated list: they say nothing the stated intent does not (only the running time shows).",
  "Hidden tool names",
);

export const INTENT_SETTINGS = [
  intentEnabled,
  intentSpinner,
  intentSpinnerStyle,
  intentSpinnerMs,
  intentWorking,
  intentSeparator,
  intentUnitSeconds,
  intentUnitMinutes,
  intentHiddenTools,
] as const;

export interface IntentConfig {
  readonly enabled: boolean;
  readonly spinner: readonly string[];
  readonly spinnerStyle: string;
  readonly spinnerMs: number;
  readonly working: string;
  readonly separator: string;
  readonly unitSeconds: string;
  readonly unitMinutes: string;
  readonly hiddenTools: readonly string[];
}

export function intentConfig(get: <T>(definition: SettingDefinition<T>) => T): IntentConfig {
  const style = get(intentSpinnerStyle);
  return {
    enabled: get(intentEnabled),
    spinner: graphemes(style === "frames" ? get(intentSpinner) : SPINNER_STYLES[style]),
    spinnerStyle: style,
    spinnerMs: get(intentSpinnerMs),
    working: get(intentWorking),
    separator: get(intentSeparator),
    unitSeconds: get(intentUnitSeconds),
    unitMinutes: get(intentUnitMinutes),
    hiddenTools: get(intentHiddenTools)
      .split(",")
      .map((name) => name.trim())
      .filter((name) => name !== ""),
  };
}
