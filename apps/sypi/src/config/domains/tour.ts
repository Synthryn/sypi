import {
  boolSetting,
  choiceSetting,
  intSetting,
  textSetting,
  type SettingDefinition,
} from "../registry.ts";
import { textTable, textValues } from "../text-table.ts";

const ui = (group: string, label: string) => ({ tab: "Interface", group, label });

/** The tour's callouts, in their default order. */
const TOUR_STEP_IDS = [
  "welcome",
  "transcript",
  "composer",
  "approvals",
  "statusline",
  "sidebarLeft",
  "sidebarRight",
  "palette",
  "settings",
  "extensions",
] as const;
type StepId = (typeof TOUR_STEP_IDS)[number];
/** A step as `tour.steps` names it: `sidebarLeft` is written `sidebar-left`. */
const tokenOf = (id: string): string => id.replace(/[A-Z]/gu, (c) => `-${c.toLowerCase()}`);
const STEP_TOKENS = TOUR_STEP_IDS.map(tokenOf);
const STEP_BY_TOKEN = new Map(TOUR_STEP_IDS.map((id) => [tokenOf(id), id]));
// Configs saved before the rename say `sidebarLeft`; it still loads.
const ACCEPTED = [...new Set([...STEP_TOKENS, ...TOUR_STEP_IDS])].join("|");
const IDS = new RegExp(`^(\\s*(${ACCEPTED})\\s*(,\\s*(${ACCEPTED})\\s*)*)?$`, "u");

const TOUR_TIP_MODES = ["daily", "launch", "first"] as const;

export const tourDone = boolSetting({
  id: "tour.done",
  default: false,
  scopes: ["global", "live"],
  description:
    "The guided tour was finished or skipped. It is not offered again once true; /tour runs it again.",
  ui: ui("Guided tour", "Tour done"),
});
const stepsText = textSetting({
  id: "tour.steps",
  default: STEP_TOKENS.join(","),
  empty: true,
  pattern: IDS,
  expect: `a comma-separated list of steps: ${STEP_TOKENS.join(", ")}`,
  description: "Callouts of the tour, in order; a step left out is not shown.",
  ui: ui("Guided tour", "Steps"),
});
/** An old camelCase step loads, and is written back, as its kebab-case name. */
const tourSteps: SettingDefinition<string> = {
  ...stepsText,
  parse: (value) => {
    const checked = stepsText.parse(value);
    return "error" in checked
      ? checked
      : { value: checked.value.replace(/\b[a-z]+[A-Z]\w*/gu, tokenOf) };
  },
};
const tourWidth = intSetting({
  id: "tour.width",
  default: 54,
  min: 24,
  max: 120,
  description: "Width of a callout in columns (never wider than the window).",
  ui: ui("Guided tour look", "Callout width"),
});
const tourCenterBelow = intSetting({
  id: "tour.centerBelowColumns",
  default: 80,
  min: 20,
  max: 400,
  description:
    "Windows narrower than this draw every callout as a centred card instead of beside its region.",
  ui: ui("Guided tour look", "Centre cards below (columns)"),
});
const tourCenterBelowRows = intSetting({
  id: "tour.centerBelowRows",
  default: 30,
  min: 8,
  max: 200,
  description:
    "Windows shorter than this draw every callout as a centred card, so none is cut off.",
  ui: ui("Guided tour look", "Centre cards below (rows)"),
});
const tourComposerRows = intSetting({
  id: "tour.composerRows",
  default: 8,
  min: 1,
  max: 20,
  description: "Rows the composer takes at the bottom, so its callout sits just above it.",
  ui: ui("Guided tour look", "Composer rows"),
});
const tourHighlight = boolSetting({
  id: "tour.highlight",
  default: true,
  description:
    "Outline the part of the screen a callout is about, measured from where it is drawn right now. Off shows the callout card only.",
  ui: ui("Guided tour look", "Outline the region"),
});
const tourTipsEnabled = boolSetting({
  id: "tour.tipsEnabled",
  default: true,
  description: "Show a tip on the welcome card of an empty conversation.",
  ui: ui("Tips", "Show tips"),
});
const tourTipMode = choiceSetting({
  id: "tour.tipMode",
  default: "daily",
  options: TOUR_TIP_MODES,
  description:
    "Which tip shows: one per day (the same all day), a different one at each launch, or always the first.",
  ui: ui("Tips", "Rotation"),
});
const tourTips = textSetting({
  id: "tour.tips",
  default: [
    "Press {palette.open} to run any command, switch sessions or change a setting",
    "Type / in the composer to list the slash commands",
    "Type @ in the composer to attach a file",
    "Start a line with ! to run a shell command and keep its output in the conversation",
    "Press {settings.open} to open Settings; every label, colour and key can be changed there",
    "Press {sidebar.left.toggle} to show or hide the left sidebar",
    "Press {session.new} to start a new session without losing this one",
    "Press {session.switch} to jump between sessions",
    "Press Esc while the agent works to stop it",
    "Run /tour any time to see the guided tour again",
  ].join(" | "),
  empty: true,
  description:
    "Tips to rotate through, separated by |. {action.id} shows that action's key, e.g. {palette.open}. Empty shows none.",
  ui: ui("Tips", "Tips"),
});

const STEP_TEXT: Readonly<Record<(typeof TOUR_STEP_IDS)[number], readonly [string, string]>> = {
  welcome: [
    "Welcome to SyPi",
    "A short tour of the places you will use most. Use the arrow keys, Enter to go on, Esc to leave.",
  ],
  transcript: [
    "The conversation",
    "Messages, thinking and tool results appear here as the agent works. Scroll with the wheel or PageUp and PageDown; click a tool card to expand it.",
  ],
  composer: [
    "The composer",
    "Write a message and press Enter. Type / for commands, @ for files, $ for skills and ! for shell commands.",
  ],
  approvals: [
    "Approvals",
    "When the agent wants to run a command or change a file you have not allowed yet, the question appears just above the composer. Nothing runs until you answer.",
  ],
  statusline: [
    "The status line",
    "The model, context use, branch and other details sit on the bottom row. Which parts show is up to you in Settings.",
  ],
  sidebarLeft: [
    "The left sidebar",
    "Your sessions and outline, beside the conversation. {sidebar.left.toggle} shows or hides it.",
  ],
  sidebarRight: [
    "The right sidebar",
    "Todos, changed files and other panels live here. {sidebar.right.toggle} shows or hides it.",
  ],
  palette: [
    "The command palette",
    "Every action, session and setting is one search away. Press {palette.open}.",
  ],
  settings: [
    "Settings",
    "Themes, layout, keys, wording and behaviour are all settings. Press {settings.open}.",
  ],
  extensions: [
    "Plugins",
    "Add plugins, MCP servers and skills from the catalog. Open the palette with {palette.open} and choose {extensions.open}.",
  ],
};

const rows: Record<string, readonly [string, string, string]> = {};
for (const id of TOUR_STEP_IDS) {
  const [title, body] = STEP_TEXT[id];
  rows[`${id}Title`] = [title, `${id} title`, `Heading of the ${id} callout.`];
  rows[`${id}Body`] = [
    body,
    `${id} text`,
    `Body of the ${id} callout; {action.id} shows that action's key.`,
  ];
}
const TEXT = textTable(
  "tour",
  { group: "Guided tour text" },
  {
    ...rows,
    next: ["Next", "Next button", "Label of the button that goes to the next callout."],
    back: ["Back", "Back button", "Label of the button that returns to the previous callout."],
    skip: ["Skip tour", "Skip button", "Label of the button that leaves the tour."],
    finish: ["Done", "Finish button", "Label of the next button on the last callout."],
    stepCount: [
      "{n} of {total}",
      "Step counter",
      "Progress text; {n} is the step, {total} the count.",
    ],
    hints: [
      "\u2190/\u2192 move  Enter next  Esc skip",
      "Key hints",
      "Hint line on each callout; empty hides it.",
    ],
    hidden: [
      "Not visible at this window size; make the window larger to see it.",
      "Hidden region note",
      "Added to a callout whose region is not on screen right now.",
    ],
    runTitle: ["Guided tour", "Palette title", "Name of the tour's entry in the palette."],
    tipLabel: ["Tip", "Tip label", "Word before the tip on the welcome card; empty shows none."],
    pointerUp: ["\u25B2", "Pointer up", "Marker pointing up at a region above the callout."],
    pointerDown: ["\u25BC", "Pointer down", "Marker pointing down at a region below the callout."],
    pointerLeft: ["\u25C0", "Pointer left", "Marker pointing left at a region beside the callout."],
    pointerRight: [
      "\u25B6",
      "Pointer right",
      "Marker pointing right at a region beside the callout.",
    ],
  },
);

export const TOUR_SETTINGS = [
  tourDone,
  tourSteps,
  tourWidth,
  tourCenterBelow,
  tourCenterBelowRows,
  tourComposerRows,
  tourHighlight,
  tourTipsEnabled,
  tourTipMode,
  tourTips,
  ...Object.values(TEXT),
];

export interface TourConfig {
  readonly done: boolean;
  readonly steps: readonly StepId[];
  readonly width: number;
  readonly centerBelowColumns: number;
  readonly centerBelowRows: number;
  readonly composerRows: number;
  readonly highlight: boolean;
  readonly tipsEnabled: boolean;
  readonly tipMode: (typeof TOUR_TIP_MODES)[number];
  readonly tips: readonly string[];
  readonly text: Readonly<Record<string, string>>;
}

export function tourConfig(get: <T>(definition: SettingDefinition<T>) => T): TourConfig {
  return {
    done: get(tourDone),
    steps: get(tourSteps)
      .split(",")
      .flatMap((part) => STEP_BY_TOKEN.get(part.trim()) ?? []),
    width: get(tourWidth),
    centerBelowColumns: get(tourCenterBelow),
    centerBelowRows: get(tourCenterBelowRows),
    composerRows: get(tourComposerRows),
    highlight: get(tourHighlight),
    tipsEnabled: get(tourTipsEnabled),
    tipMode: get(tourTipMode),
    tips: get(tourTips)
      .split("|")
      .map((part) => part.trim())
      .filter((part) => part !== ""),
    text: textValues(TEXT, get),
  };
}
