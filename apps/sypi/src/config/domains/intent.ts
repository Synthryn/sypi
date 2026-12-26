import {
  boolSetting,
  choiceSetting,
  intSetting,
  textSetting,
  type ReadSetting,
  commaList,
} from "../registry.ts";
import { graphemes } from "../../text/graphemes.ts";

const text = (key: string, value: string, description: string, label: string) =>
  textSetting({
    id: `intent.${key}`,
    default: value,
    empty: true,
    description,
    ui: { tab: "Labels", group: "Activity line", label },
  });

const intentEnabled = boolSetting({
  id: "intent.enabled",
  default: true,
  description: "Show what the agent is doing above the composer.",
  ui: { tab: "Appearance", group: "Activity line", label: "Show activity line" },
});
const intentSpinner = text(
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
const intentSpinnerStyle = choiceSetting({
  id: "intent.spinnerStyle",
  default: "frames",
  options: ["frames", "dots", "line", "pulse", "gem"] as const,
  description:
    "The spinner's look: a ready-made style, or frames to draw the characters of Spinner frames.",
  ui: { tab: "Appearance", group: "Activity line", label: "Spinner style" },
});
const intentSpinnerMs = intSetting({
  id: "intent.spinnerMs",
  // 100 ms turns the default 10-frame braille spinner once a second; every spinner shares it.
  default: 100,
  min: 40,
  max: 2000,
  description: "Milliseconds between spinner frames, for the activity line and tool cards alike.",
  ui: { tab: "Appearance", group: "Activity line", label: "Spinner interval" },
});
const intentWorking = text(
  "working",
  "working",
  "Shown while a run is active and no intent or tool is known.",
  "Working label",
);
const intentAwaitingAnswer = text(
  "awaitingAnswer",
  "Waiting for your answer",
  "Shown instead of the spinner and stop hint while a compaction question is open.",
  "Waiting for your answer",
);
const intentPromptWaits = text(
  "promptWaits",
  "1 prompt waits",
  'Follows "Waiting for your answer" when one prompt is queued.',
  "One queued prompt",
);
const intentPromptsWait = text(
  "promptsWait",
  "{count} prompts wait",
  'Follows "Waiting for your answer" when several prompts are queued; {count} is their number.',
  "Queued prompts",
);
const intentSeparator = text(
  "separator",
  "  \u00b7  ",
  "Between the intent and the running tool.",
  "Separator",
);
const intentUnitSeconds = text("unitSeconds", "s", "Unit after seconds.", "Seconds unit");
const intentUnitMinutes = text("unitMinutes", "m", "Unit after minutes.", "Minutes unit");

const intentHiddenTools = text(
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
  intentAwaitingAnswer,
  intentPromptWaits,
  intentPromptsWait,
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
  readonly awaitingAnswer: string;
  readonly promptWaits: string;
  readonly promptsWait: string;
  readonly separator: string;
  readonly unitSeconds: string;
  readonly unitMinutes: string;
  readonly hiddenTools: readonly string[];
}

export function intentConfig(get: ReadSetting): IntentConfig {
  const style = get(intentSpinnerStyle);
  return {
    enabled: get(intentEnabled),
    spinner: graphemes(style === "frames" ? get(intentSpinner) : SPINNER_STYLES[style]),
    spinnerStyle: style,
    spinnerMs: get(intentSpinnerMs),
    working: get(intentWorking),
    awaitingAnswer: get(intentAwaitingAnswer),
    promptWaits: get(intentPromptWaits),
    promptsWait: get(intentPromptsWait),
    separator: get(intentSeparator),
    unitSeconds: get(intentUnitSeconds),
    unitMinutes: get(intentUnitMinutes),
    hiddenTools: commaList(get(intentHiddenTools)),
  };
}
