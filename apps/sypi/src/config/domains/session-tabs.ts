import {
  boolSetting,
  choiceSetting,
  intSetting,
  textSetting,
  type SettingDefinition,
} from "../registry.ts";
import { graphemes } from "../../text/graphemes.ts";
import { textTable, textValues, type TextValues } from "../text-table.ts";

const ui = (label: string) => ({ tab: "Appearance", group: "Session tabs", label });

const position = choiceSetting({
  id: "sessionTabs.position",
  default: "top",
  options: ["top", "off"] as const,
  description: "Show the open sessions as a tab strip above the header, or not at all.",
  ui: ui("Tab strip"),
});
const autoHide = boolSetting({
  id: "sessionTabs.autoHide",
  default: true,
  description: "Keep the tab strip away while only one session is open.",
  ui: ui("Hide with one session"),
});
const restore = boolSetting({
  id: "sessionTabs.restore",
  default: true,
  description: "Bring the open tabs (and their order) back when the client starts again.",
  ui: ui("Restore tabs"),
});
const titleFrom = choiceSetting({
  id: "sessionTabs.titleFrom",
  default: "message",
  options: ["message", "session"] as const,
  description:
    "What names a tab: the first line of the session's first request, or the session's own name.",
  ui: ui("Tab title"),
});
const maxTitle = intSetting({
  id: "sessionTabs.maxTitle",
  default: 24,
  min: 4,
  max: 80,
  description: "Characters of a title a tab shows before cutting it with an ellipsis.",
  ui: ui("Tab title length"),
});
const maxTabs = intSetting({
  id: "sessionTabs.maxTabs",
  default: 20,
  min: 2,
  max: 100,
  description: "Most tabs kept open; opening another closes the oldest idle one.",
  ui: ui("Most tabs"),
});
const collapseBelow = intSetting({
  id: "sessionTabs.collapseBelow",
  default: 60,
  min: 0,
  max: 200,
  description:
    "Windows narrower than this many columns show the current tab and a menu of all tabs instead of the strip; 0 always draws the strip.",
  ui: ui("Tab menu below"),
});
const showClose = boolSetting({
  id: "sessionTabs.showClose",
  default: true,
  description: "Draw a close button on every tab (middle-click and the close key still work).",
  ui: ui("Close buttons"),
});
const showNew = boolSetting({
  id: "sessionTabs.showNew",
  default: true,
  description: "Draw the button that starts a new session in a new tab.",
  ui: ui("New tab button"),
});
const spinner = textSetting({
  id: "sessionTabs.spinner",
  default: "\u280B\u2819\u2839\u2838\u283C\u2834\u2826\u2827\u2807\u280F",
  empty: true,
  description:
    "Spinner frames of a tab whose session is running, one character each; empty draws none.",
  ui: ui("Running spinner"),
});
const spinnerMs = intSetting({
  id: "sessionTabs.spinnerMs",
  default: 100,
  min: 40,
  max: 2000,
  description: "Milliseconds between spinner frames. Nothing ticks while no tab runs.",
  ui: ui("Spinner interval"),
});

const TEXT = textTable(
  "sessionTabs",
  { tab: "Text", group: "Session tabs" },
  {
    newLabel: [
      "New tab",
      "New tab label",
      "The name of the plus button that starts a new session in a new tab.",
    ],
    closeLabel: ["\u00D7", "Close", "The close button of a tab."],
    menuLabel: [
      "Tabs",
      "Tabs menu label",
      "The name of the button and sheet that list every open tab on a narrow window.",
    ],
    scrollLeft: ["\u2039", "Scroll left", "Shown when tabs are hidden on the left."],
    scrollRight: ["\u203A", "Scroll right", "Shown when tabs are hidden on the right."],
    dot: ["\u25CF", "Attention dot", "Marks a background tab that needs you or has news."],
    untitled: [
      "New session",
      "Untitled tab",
      "Name of a tab whose session has neither request nor name.",
    ],
    lastTab: [
      "This is the only open tab.",
      "Last tab",
      "Toast when the only open tab is asked to close.",
    ],
  },
);

export const SESSION_TABS_SETTINGS = [
  position,
  autoHide,
  restore,
  titleFrom,
  maxTitle,
  maxTabs,
  collapseBelow,
  showClose,
  showNew,
  spinner,
  spinnerMs,
  ...Object.values(TEXT),
] as const;

export type SessionTabsConfig = TextValues<typeof TEXT> & {
  readonly position: "top" | "off";
  readonly autoHide: boolean;
  readonly restore: boolean;
  readonly titleFrom: "message" | "session";
  readonly maxTitle: number;
  readonly maxTabs: number;
  readonly collapseBelow: number;
  readonly showClose: boolean;
  readonly showNew: boolean;
  readonly spinner: readonly string[];
  readonly spinnerMs: number;
};

export function sessionTabsConfig(
  get: <T>(definition: SettingDefinition<T>) => T,
): SessionTabsConfig {
  return {
    ...textValues(TEXT, get),
    position: get(position),
    autoHide: get(autoHide),
    restore: get(restore),
    titleFrom: get(titleFrom),
    maxTitle: get(maxTitle),
    maxTabs: get(maxTabs),
    collapseBelow: get(collapseBelow),
    showClose: get(showClose),
    showNew: get(showNew),
    spinner: graphemes(get(spinner)),
    spinnerMs: get(spinnerMs),
  };
}
