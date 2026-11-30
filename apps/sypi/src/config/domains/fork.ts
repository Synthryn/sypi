import { boolSetting, intSetting, type SettingDefinition } from "../registry.ts";
import { DIRECTORIES_SETTINGS } from "./directories.ts";
import { HANDOFF_SETTINGS } from "./handoff.ts";
import { textTable, textValues, type TextValues } from "../text-table.ts";

const UI = { tab: "Interface", group: "Forking sessions" } as const;

const forkExcerptChars = intSetting({
  id: "fork.excerptChars",
  default: 80,
  min: 10,
  max: 500,
  description:
    "How much of the message a session was forked from is kept as its 'forked from' line, and shown for each message in the fork picker.",
  ui: { ...UI, label: "Excerpt length" },
});
const forkNest = boolSetting({
  id: "fork.nest",
  default: true,
  description:
    "List a forked session under the session it was forked from in the library, with its 'forked from' line. Off lists every session on its own.",
  ui: { ...UI, label: "Nest forks in the library" },
});

const FORK_TEXT = textTable("fork", UI, {
  nameTemplate: [
    "Fork of {title}",
    "Fork name",
    "Name given to a forked session; {title} is the title of the session it was forked from.",
  ],
  forkedFrom: [
    "forked from “{excerpt}”",
    "Forked-from line",
    "Line under a forked session in the library and the tree; {excerpt} is the start of the message it was forked from.",
  ],
  forkedNotice: [
    "Forked from “{excerpt}”. The original session is unchanged.",
    "Forked notice",
    "Notice in the new session's transcript after a fork; {excerpt} is the start of the message it ends at.",
  ],
  failed: [
    "Could not fork: {reason}",
    "Fork failure",
    "Notice in the transcript when a fork was refused or failed; {reason} is the runtime's words.",
  ],
  unavailable: [
    "This runtime cannot fork sessions",
    "Fork unavailable",
    "Notice when the connected runtime has no fork support.",
  ],
  pickWord: [
    "pick",
    "Pick word",
    "`/fork pick` lists the messages to fork from; `/fork` alone forks from the last finished reply. Empty turns the word off.",
  ],
  pickTitle: ["Fork from a message", "Picker title", "Heading of the message picker."],
  pickPlaceholder: ["Search messages", "Picker search hint", "Hint in the picker's search field."],
  pickEmpty: [
    "No finished messages to fork from yet",
    "Picker empty text",
    "Shown when the session has no message that can be forked from.",
  ],
  userRole: ["You", "Picker user label", "Names a message you wrote in the picker."],
  assistantRole: ["Assistant", "Picker assistant label", "Names a reply in the picker."],
  treeTitle: ["Session tree", "Tree title", "Heading of the session tree."],
  treePlaceholder: ["Search sessions", "Tree search hint", "Hint in the tree's search field."],
  treeEmpty: [
    "No sessions yet",
    "Tree empty text",
    "Shown when there is no session family to draw.",
  ],
  treeBranch: [
    "└ ",
    "Branch mark",
    "Drawn before a forked session's title in the tree and the library.",
  ],
  treeIndent: ["  ", "Indent", "Drawn once per level of depth before a session's title."],
  treeCurrent: ["current", "Current mark", "Marks the session being served in the tree."],
  blockedLabel: [
    "Fork from last good message",
    "Blocked-session button",
    "Button on the card of a session that cannot continue: forks from the last reply that finished.",
  ],
});

export const FORK_SETTINGS = [
  forkExcerptChars,
  forkNest,
  ...Object.values(FORK_TEXT),
  ...HANDOFF_SETTINGS,
  ...DIRECTORIES_SETTINGS,
] as const;

export type ForkConfig = TextValues<typeof FORK_TEXT> & {
  readonly excerptChars: number;
  readonly nest: boolean;
};

export function forkConfig(get: <T>(definition: SettingDefinition<T>) => T): ForkConfig {
  return {
    ...textValues(FORK_TEXT, get),
    excerptChars: get(forkExcerptChars),
    nest: get(forkNest),
  };
}
