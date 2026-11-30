import { intSetting, type SettingDefinition } from "../registry.ts";
import { textTable, textValues, type TextValues } from "../text-table.ts";

const ui = (label: string) => ({ tab: "Appearance", group: "Split view", label });

export const splitMinColumns = intSetting({
  id: "split.minColumns",
  default: 100,
  min: 40,
  max: 400,
  description:
    "Columns the conversation area needs (the terminal's width less the sidebars) before the second session shows beside it; with less, the choice is kept and one pane is drawn.",
  ui: ui("Show from columns"),
});
const splitShare = intSetting({
  id: "split.share",
  default: 45,
  min: 10,
  max: 90,
  description: "Share of the conversation area the second pane takes, in percent, when it opens.",
  ui: ui("Pane share (%)"),
});
const splitMinShare = intSetting({
  id: "split.minShare",
  default: 20,
  min: 5,
  max: 50,
  description: "Smallest share the divider lets the second pane have, in percent.",
  ui: ui("Smallest share (%)"),
});
const splitMaxShare = intSetting({
  id: "split.maxShare",
  default: 75,
  min: 50,
  max: 95,
  description: "Largest share the divider lets the second pane have, in percent.",
  ui: ui("Largest share (%)"),
});
const splitStep = intSetting({
  id: "split.step",
  default: 5,
  min: 1,
  max: 25,
  description: "Percent the divider moves for each press of an arrow key or a resize key.",
  ui: ui("Resize step (%)"),
});
const splitListLimit = intSetting({
  id: "split.listLimit",
  default: 50,
  min: 5,
  max: 500,
  description: "Most saved sessions the chooser lists besides the ones already loaded.",
  ui: ui("Sessions listed"),
});

const TEXT = textTable(
  "split",
  { tab: "Appearance", group: "Split view text" },
  {
    title: ["{title}", "Pane title", "Heading of the second pane; {title} is the session's name."],
    readOnly: [
      "Read only",
      "Read-only chip",
      "Chip that says the second pane shows a session without taking input. Empty leaves it out.",
    ],
    closeLabel: ["Close", "Close button", "Button that closes the second pane."],
    swapLabel: [
      "Continue here",
      "Continue button",
      "Button that makes the pane's session the one the composer continues. Empty leaves it out.",
    ],
    changeLabel: ["Change", "Change button", "Button that opens the chooser for another session."],
    empty: [
      "Nothing to show yet. This session has no messages.",
      "Empty text",
      "Shown in the pane while its session has no messages.",
    ],
    chooserTitle: ["Show beside this session", "Chooser title", "Heading of the session chooser."],
    chooserPlaceholder: [
      "Search sessions",
      "Chooser placeholder",
      "Hint in the chooser's search field.",
    ],
    chooserEmpty: [
      "No other session to show.",
      "Chooser empty text",
      "Shown when no other session is known.",
    ],
    listFailed: [
      "Could not list saved sessions: {reason}",
      "List failure toast",
      "Toast shown when the saved sessions could not be listed for the chooser; {reason} is the runtime's words.",
    ],
    loadFailed: [
      "Could not load that session: {reason}",
      "Load failure toast",
      "Toast shown when a saved session could not be read; {reason} is the runtime's words.",
    ],
    swapFailed: [
      "Could not continue that session: {reason}",
      "Continue failure toast",
      "Toast shown when the runtime refused to switch; {reason} is its words.",
    ],
    savedChip: [
      "Saved",
      "Saved chip",
      "Chip on a pane whose session is loaded from storage rather than live. Empty leaves it out.",
    ],
    liveChip: [
      "Live",
      "Live chip",
      "Chip on a pane whose session is in the running client. Empty leaves it out.",
    ],
    dividerLabel: [
      "Resize the split",
      "Divider label",
      "Accessible name of the divider; Left and Right (or the resize keys) move it.",
    ],
  },
);

export const SPLIT_SETTINGS = [
  splitMinColumns,
  splitShare,
  splitMinShare,
  splitMaxShare,
  splitStep,
  splitListLimit,
  ...Object.values(TEXT),
];

export type SplitConfig = TextValues<typeof TEXT> & {
  readonly minColumns: number;
  readonly share: number;
  readonly minShare: number;
  readonly maxShare: number;
  readonly step: number;
  readonly listLimit: number;
};

export function splitConfig(get: <T>(definition: SettingDefinition<T>) => T): SplitConfig {
  return {
    ...textValues(TEXT, get),
    minColumns: get(splitMinColumns),
    share: get(splitShare),
    minShare: get(splitMinShare),
    maxShare: get(splitMaxShare),
    step: get(splitStep),
    listLimit: get(splitListLimit),
  };
}
