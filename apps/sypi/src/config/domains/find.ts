import {
  boolSetting,
  choiceSetting,
  intSetting,
  textSetting,
  type ReadSetting,
} from "../registry.ts";
import { textTable, textValues, type TextValues } from "../text-table.ts";

const ui = (label: string) => ({ tab: "Interface", group: "Find in conversation", label });
const key = (id: string, value: string, label: string, description: string) =>
  textSetting({
    id: `find.${id}`,
    default: value,
    description,
    ui: { tab: "Keys", group: "Find in conversation", label },
    chord: true,
  });

const TONES = ["warning", "info", "success", "danger", "accent"] as const;
export type FindTone = (typeof TONES)[number];

const enabled = boolSetting({
  id: "find.enabled",
  default: true,
  description: "Offer the find bar over the conversation (/find and its key).",
  ui: ui("Find bar"),
});
export const findKey = key(
  "key",
  "ctrl+f",
  "Find in conversation",
  "Opens the find bar over the conversation.",
);
const caseKey = key(
  "caseKey",
  "alt+c",
  "Find: match case",
  "Switches case-sensitive matching while the find bar is focused.",
);
const regexKey = key(
  "regexKey",
  "alt+r",
  "Find: regular expression",
  "Switches regular-expression matching while the find bar is focused.",
);
const wordKey = key(
  "wordKey",
  "alt+d",
  "Find: whole word",
  "Switches whole-word matching while the find bar is focused.",
);
const caseSensitive = boolSetting({
  id: "find.caseSensitive",
  default: false,
  description: "Start each search matching upper and lower case apart.",
  ui: ui("Match case"),
});
const regex = boolSetting({
  id: "find.regex",
  default: false,
  description: "Start each search reading the query as a regular expression.",
  ui: ui("Regular expression"),
});
const wholeWord = boolSetting({
  id: "find.wholeWord",
  default: false,
  description: "Start each search matching whole words only.",
  ui: ui("Whole word"),
});
const includeTools = boolSetting({
  id: "find.includeTools",
  default: true,
  description: "Search the arguments and output of tool calls as well as the messages.",
  ui: ui("Search tool cards"),
});
const expandTools = boolSetting({
  id: "find.expandTools",
  default: true,
  description: "Open a tool card when the match being shown is inside it.",
  ui: ui("Open tool cards"),
});
const restoreOnClose = boolSetting({
  id: "find.restoreOnClose",
  default: true,
  description: "Closing the bar puts the conversation back where it was when the bar opened.",
  ui: ui("Restore position on close"),
});
const minChars = intSetting({
  id: "find.minChars",
  default: 1,
  min: 1,
  max: 20,
  description: "Characters the query needs before anything is searched.",
  ui: ui("Search from characters"),
});
const maxMatches = intSetting({
  id: "find.maxMatches",
  default: 10000,
  min: 100,
  max: 1000000,
  description: "Matches counted before the search stops and the count shows a plus.",
  ui: ui("Most matches counted"),
});
const olderPages = intSetting({
  id: "find.olderPages",
  default: 20,
  min: 0,
  max: 500,
  description:
    "Pages of saved history one jump may load while looking for an earlier match; 0 searches only what is loaded.",
  ui: ui("Older pages per jump"),
});
const matchTone = choiceSetting({
  id: "find.matchTone",
  default: "warning",
  options: TONES,
  description: "Colour of every match in the conversation.",
  ui: ui("Match colour"),
});
const currentTone = choiceSetting({
  id: "find.currentTone",
  default: "accent",
  options: TONES,
  description: "Colour of the match the bar is on.",
  ui: ui("Current match colour"),
});

const TEXT = textTable(
  "find",
  { group: "Find in conversation" },
  {
    placeholder: ["Find in conversation", "Placeholder", "Hint in the find bar's field."],
    counter: ["{at} of {total}", "Count", "Position among the matches; {at} and {total}."],
    capped: ["{at} of {total}+", "Count when capped", "Count once the match limit was reached."],
    none: ["No results", "No results", "Shown when nothing matches."],
    invalid: ["Invalid pattern", "Invalid pattern", "Shown when the regular expression is wrong."],
    slow: [
      "Pattern too slow",
      "Pattern too slow",
      "Shown when the regular expression takes too long.",
    ],
    caseLabel: ["Aa", "Match case button", "Label of the match-case toggle."],
    regexLabel: [".*", "Regex button", "Label of the regular-expression toggle."],
    wordLabel: ["ab", "Whole word button", "Label of the whole-word toggle."],
    previousLabel: ["\u2191", "Previous button", "Label of the button to the previous match."],
    nextLabel: ["\u2193", "Next button", "Label of the button to the next match."],
    closeLabel: ["\u2715", "Close button", "Label of the button that closes the bar."],
  },
);

export const FIND_SETTINGS = [
  enabled,
  findKey,
  caseKey,
  regexKey,
  wordKey,
  caseSensitive,
  regex,
  wholeWord,
  includeTools,
  expandTools,
  restoreOnClose,
  minChars,
  maxMatches,
  olderPages,
  matchTone,
  currentTone,
  ...Object.values(TEXT),
] as const;

export type FindConfig = TextValues<typeof TEXT> & {
  readonly enabled: boolean;
  readonly caseKey: string;
  readonly regexKey: string;
  readonly wordKey: string;
  readonly caseSensitive: boolean;
  readonly regex: boolean;
  readonly wholeWord: boolean;
  readonly includeTools: boolean;
  readonly expandTools: boolean;
  readonly restoreOnClose: boolean;
  readonly minChars: number;
  readonly maxMatches: number;
  readonly olderPages: number;
  readonly matchTone: FindTone;
  readonly currentTone: FindTone;
};

export function findConfig(get: ReadSetting): FindConfig {
  return {
    ...textValues(TEXT, get),
    enabled: get(enabled),
    caseKey: get(caseKey),
    regexKey: get(regexKey),
    wordKey: get(wordKey),
    caseSensitive: get(caseSensitive),
    regex: get(regex),
    wholeWord: get(wholeWord),
    includeTools: get(includeTools),
    expandTools: get(expandTools),
    restoreOnClose: get(restoreOnClose),
    minChars: get(minChars),
    maxMatches: get(maxMatches),
    olderPages: get(olderPages),
    matchTone: get(matchTone),
    currentTone: get(currentTone),
  };
}
