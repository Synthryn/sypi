import { boolSetting, intSetting, sensitive, type ReadSetting } from "../registry.ts";
import { textTable, textValues, type TextValues } from "../text-table.ts";

const ui = (group: string, label: string, tab = "Interface") => ({ tab, group, label });

const askEnabled = boolSetting({
  id: "ask.enabled",
  default: true,
  description:
    "Let the agent stop and ask you a question (a choice or free text) when it cannot go on without a decision. Off: the agent is not offered the tool and decides alone.",
  ui: ui("Questions from the agent", "Agent may ask questions"),
});
const askTimeoutSeconds = intSetting({
  id: "ask.timeoutSeconds",
  default: 0,
  min: 0,
  max: 3600,
  description:
    "Seconds a question waits before it answers itself with the agent's recommended option. 0 waits until you answer. A question that names its own timeout keeps it.",
  ui: ui("Questions from the agent", "Default timeout (seconds)"),
});
const askMaxTimeoutSeconds = intSetting({
  id: "ask.maxTimeoutSeconds",
  default: 3600,
  min: 0,
  max: 3600,
  description:
    "Longest time limit a question of the agent may have, whoever set it; a longer one is lowered to this. 0 turns time limits off: every question waits until you answer.",
  ui: ui("Questions from the agent", "Longest timeout (seconds)"),
});
const askUnattendedMinutes = intSetting({
  id: "ask.unattendedMinutes",
  default: 10,
  min: 0,
  max: 1440,
  description:
    "Minutes a question that never times out keeps waiting while no SyPi window is attached before it is skipped, so an unattended run does not hang for ever. 0 waits until a window returns.",
  ui: ui("Questions from the agent", "Skip when unattended (minutes)"),
});
const askMaxRows = intSetting({
  id: "ask.maxRows",
  default: 24,
  min: 6,
  max: 100,
  description: "Tallest the question card grows above the composer before it scrolls.",
  ui: ui("Questions from the agent", "Card max height"),
});
const askMaxHeightPercent = intSetting({
  id: "ask.maxHeightPercent",
  default: 60,
  min: 20,
  max: 100,
  description:
    "Tallest the question card grows as a share of the terminal height; the options scroll inside it so the question and the buttons stay in view.",
  ui: ui("Questions from the agent", "Card max height (% of screen)"),
});
const askMinRows = intSetting({
  id: "ask.minRows",
  default: 11,
  min: 6,
  max: 100,
  description:
    "Rows the question card keeps on a short screen, so its question, a few options and its buttons stay in reach even when the share of the screen is smaller.",
  ui: ui("Questions from the agent", "Card min height"),
});
const askHideComposer = boolSetting({
  id: "ask.hideComposer",
  default: true,
  description:
    "Hide the message box while a question waits, so the card has the room on a short screen. The draft is kept and the box returns when the question is answered.",
  ui: ui("Questions from the agent", "Hide the composer while asking"),
});
const askCompactBelowRows = intSetting({
  id: "ask.compactBelowRows",
  default: 30,
  min: 4,
  max: 200,
  description:
    "Below this many screen rows the buttons of every card docked above the message box (approval, question, permission, settings change) are one row tall, so the words keep their room.",
  ui: ui("Questions from the agent", "Compact card buttons below rows"),
});
const askPermissionGuardMillis = sensitive(
  intSetting({
    id: "ask.permissionGuardMillis",
    default: 1000,
    min: 0,
    max: 10000,
    description:
      "Milliseconds a permission, approval or question card ignores answers after it appears, so keys typed for the message box answer nothing.",
    ui: ui("Questions from the agent", "Card press guard (ms)"),
  }),
);
const askSettingGuardMillis = sensitive(
  intSetting({
    id: "ask.settingGuardMillis",
    default: 1000,
    min: 200,
    max: 5000,
    description:
      "Milliseconds a settings-change card ignores presses after it appears, so keys typed for the message box approve nothing. The card itself is always required.",
    ui: ui("Questions from the agent", "Settings card press guard (ms)"),
  }),
);
const askShowDescriptions = boolSetting({
  id: "ask.showDescriptions",
  default: true,
  description: "Show the one-line description under each option.",
  ui: ui("Questions from the agent", "Show option descriptions"),
});
const askShowCountdown = boolSetting({
  id: "ask.showCountdown",
  default: true,
  description: "Show the time left on a question that answers itself.",
  ui: ui("Questions from the agent", "Show countdown"),
});
const askShowKeys = boolSetting({
  id: "ask.showKeys",
  default: true,
  description: "Show the key hints under the options.",
  ui: ui("Questions from the agent", "Show key hints"),
});

const ASK_TEXT = textTable(
  "ask",
  { group: "Questions from the agent" },
  {
    title: ["Question", "Heading", "Heading of the question card."],
    permissionTitle: [
      "Permission",
      "Permission heading",
      "Heading of a request the app itself puts to you on a package's behalf, such as letting it keep working.",
    ],
    settingTitle: [
      "Setting change",
      "Setting change heading",
      "Heading of the card that asks you to approve a settings change the agent proposed.",
    ],
    settingKey: ["Setting", "Setting row", "Row naming the setting the agent wants to change."],
    settingNow: ["Now", "Current value row", "Row showing the setting's value today."],
    settingSource: [
      "Set by",
      "Source row",
      "Row naming the layer the current value comes from (default, global, project, profile or live).",
    ],
    settingProposed: [
      "Proposed",
      "Proposed value row",
      "Row showing the value the agent proposes.",
    ],
    settingMeaning: ["About", "Meaning row", "Row describing what the setting does."],
    settingAllowed: [
      "Allowed",
      "Allowed values row",
      "Row showing the type and range or options the setting takes.",
    ],
    settingRestart: [
      "Applies after SyPi restarts.",
      "Restart note",
      "Shown on a setting change card when the change only takes effect after a restart.",
    ],
    settingNoClient: [
      "This client cannot change settings.",
      "No settings access",
      "The reason the agent is told when a proposed change is declined because this client cannot apply it.",
    ],
    settingExpired: [
      "This question already timed out, so the change was not applied.",
      "Expired change",
      "Shown when you approve a settings change after its question ran out of time.",
    ],
    queue: [
      "{count} more waiting",
      "Queue label",
      "Shown while several questions wait; {count} is the number after this one.",
    ],
    recommended: ["Recommended", "Recommended chip", "Chip on the option the agent recommends."],
    countdown: [
      "Answers itself in {time}",
      "Countdown",
      "Shown while the question has a timeout; {time} is minutes and seconds left.",
    ],
    countdownStopped: [
      "No time limit now",
      "Countdown stopped",
      "Shown instead of the countdown once you started on a timed question.",
    ],
    asksAgain: [
      "Asks again later if you don't answer",
      "Asks again note",
      "Shown instead of the countdown when no answer is not taken as one: the question comes back later.",
    ],
    otherLabel: ["Other", "Other label", "Label of the free-text field under the options."],
    otherPlaceholder: [
      "Or type your own answer",
      "Other placeholder",
      "Placeholder of the free-text field under the options.",
    ],
    textPlaceholder: [
      "Type your answer",
      "Text placeholder",
      "Placeholder of the answer field of a free-text question.",
    ],
    submit: ["Submit", "Submit button", "Button that sends the answer."],
    skip: ["Skip", "Skip button", "Button that tells the agent you chose not to answer."],
    sending: ["Sending\u2026", "Sending", "Shown while an answer travels to the runtime."],
    failed: [
      "Not sent",
      "Answer failed",
      "Prefix before the reason when the runtime refuses an answer.",
    ],
    needAnswer: [
      "Choose an option or type an answer first.",
      "Nothing to send",
      "Shown when Submit is pressed with nothing chosen and nothing typed.",
    ],
    radioOn: ["\u25CF", "Radio, chosen", "Marker of the chosen option of a single choice."],
    radioOff: ["\u25CB", "Radio, not chosen", "Marker of an option of a single choice."],
    checkOn: ["\u25A0", "Checkbox, ticked", "Marker of a ticked option of a multiple choice."],
    checkOff: ["\u25A1", "Checkbox, empty", "Marker of an unticked option of a multiple choice."],
    hintsSingle: [
      "\u2191\u2193 move  Enter submit  Tab type  Esc skip",
      "Hints, single choice",
      "Key hints of a single choice: pairs of key, two spaces, meaning.",
    ],
    hintsMultiple: [
      "\u2191\u2193 move  Space tick  Enter submit  Tab type  Esc skip",
      "Hints, multiple choice",
      "Key hints of a multiple choice: pairs of key, two spaces, meaning.",
    ],
    hintsDialogSingle: [
      "\u2191\u2193 move  Enter submit  Esc skip",
      "Hints, plugin choice",
      "Key hints of a plugin's single choice or yes/no, which takes no typed answer: pairs of key, two spaces, meaning.",
    ],
    hintsDialogMultiple: [
      "\u2191\u2193 move  Space tick  Enter submit  Esc skip",
      "Hints, plugin multiple choice",
      "Key hints of a plugin's multiple choice, which takes no typed answer: pairs of key, two spaces, meaning.",
    ],
    hintsText: [
      "Enter submit  Esc skip",
      "Hints, free text",
      "Key hints of a free-text question: pairs of key, two spaces, meaning.",
    ],
    cliChord: [
      "alt+{n}",
      "Minimal, answer key",
      "Key shown before an option in the Minimal interface; {n} is the option's number.",
    ],
    zenWaiting: [
      "waiting for you",
      "Zen, waiting note",
      "Note after the question's heading in the Zen interface while it waits for an answer.",
    ],
    cliSkip: [
      "esc to skip",
      "Minimal, skip hint",
      "Line under the options of a question in the Minimal interface.",
    ],
  },
);

export const ASK_SETTINGS = [
  askEnabled,
  askTimeoutSeconds,
  askMaxTimeoutSeconds,
  askUnattendedMinutes,
  askMaxRows,
  askMaxHeightPercent,
  askMinRows,
  askHideComposer,
  askSettingGuardMillis,
  askCompactBelowRows,
  askPermissionGuardMillis,
  askShowDescriptions,
  askShowCountdown,
  askShowKeys,
  ...Object.values(ASK_TEXT),
] as const;

export interface AskConfig extends TextValues<typeof ASK_TEXT> {
  readonly enabled: boolean;
  readonly timeoutSeconds: number;
  readonly maxTimeoutSeconds: number;
  readonly unattendedMinutes: number;
  readonly maxRows: number;
  readonly maxHeightPercent: number;
  readonly minRows: number;
  readonly hideComposer: boolean;
  readonly settingGuardMillis: number;
  readonly compactBelowRows: number;
  readonly permissionGuardMillis: number;
  readonly showDescriptions: boolean;
  readonly showCountdown: boolean;
  readonly showKeys: boolean;
}

export function askConfig(get: ReadSetting): AskConfig {
  return {
    ...textValues(ASK_TEXT, get),
    enabled: get(askEnabled),
    timeoutSeconds: get(askTimeoutSeconds),
    maxTimeoutSeconds: get(askMaxTimeoutSeconds),
    unattendedMinutes: get(askUnattendedMinutes),
    maxRows: get(askMaxRows),
    maxHeightPercent: get(askMaxHeightPercent),
    minRows: get(askMinRows),
    hideComposer: get(askHideComposer),
    settingGuardMillis: get(askSettingGuardMillis),
    compactBelowRows: get(askCompactBelowRows),
    permissionGuardMillis: get(askPermissionGuardMillis),
    showDescriptions: get(askShowDescriptions),
    showCountdown: get(askShowCountdown),
    showKeys: get(askShowKeys),
  };
}
