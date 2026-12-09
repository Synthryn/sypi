import { boolSetting, choiceSetting, intSetting, type SettingDefinition } from "../registry.ts";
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

const SUMMARIZE = ["never", "ask", "always"] as const;
const forkSummarize = choiceSetting({
  id: "fork.summarize",
  default: "ask",
  options: SUMMARIZE,
  description:
    "When you fork from an earlier message, the conversation after it stays behind. never says nothing; ask opens a question offering to summarize it (also /fork-summary); always summarizes it at once and sends the summary as the new session's first message. The summary is written by the handoff summary model (handoff.modelRole).",
  ui: { ...UI, label: "Summarize the branch left behind" },
});

const forkTreeFilter = choiceSetting({
  id: "fork.treeFilter",
  default: "all",
  options: ["all", "path", "forks"] as const,
  description:
    "Which sessions the session tree lists: all of the family, path (the sessions this one came from and was forked into), or forks (no handoff continuations).",
  ui: { ...UI, label: "Session tree filter" },
});
const forkSummarizeOnSwitch = choiceSetting({
  id: "fork.summarizeOnSwitch",
  default: "never",
  options: SUMMARIZE,
  description:
    "When you move to another branch (previous/next branch), the one you left can be summarized for this one the way a fork does: never says nothing, ask offers it, always sends the summary at once. It uses the handoff summary model (handoff.modelRole), so it spends tokens.",
  ui: { ...UI, label: "Summarize the branch left when switching" },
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
  branchIndicator: [
    "{index}/{total}",
    "Branch indicator",
    "Shown between the arrows under a message where branches differ; {index} is this branch's place and {total} how many there are.",
  ],
  branchPrevious: [
    "Previous branch",
    "Previous branch label",
    "Name of the arrow and the palette action that move to the previous branch.",
  ],
  branchNext: [
    "Next branch",
    "Next branch label",
    "Name of the arrow and the palette action that move to the next branch.",
  ],
  branchNone: [
    "This session has no other branch",
    "No branch notice",
    "Notice when previous/next branch finds no other session forked from the same message.",
  ],
  treeCurrent: ["current", "Current mark", "Marks the session being served in the tree."],
  summaryPrompt: [
    "Write a branch summary of the conversation below. It was left behind when the person forked an earlier point of the session; the new branch has none of it. Say what was tried, what worked, what failed and which files were touched, so the new branch can use what was learned. Be concise and concrete.",
    "Branch summary prompt",
    "The instructions the model gets for summarizing the branch left behind.",
  ],
  summarySeed: [
    "I forked this session from an earlier point. This is a summary of the work I left behind on the other branch:\n\n{summary}\n\nReply with one short sentence saying you have it, then wait for my next instruction.",
    "Branch summary message",
    "First message after the summary is written; {summary} is the branch summary.",
  ],
  summaryOffer: [
    "Work after that message stayed on the original session. Summarize it for this branch?",
    "Branch summary question",
    "Question asked after a fork while Summarize the branch left behind is ask; empty asks nothing.",
  ],
  summaryTitle: [
    "Summarize the other branch?",
    "Branch summary title",
    "Heading of that question.",
  ],
  summaryYes: ["Summarize", "Branch summary yes button", "Button that summarizes the branch."],
  summaryNo: ["Not now", "Branch summary no button", "Button that dismisses the question."],
  summaryFailed: [
    "Could not summarize the other branch: {reason}",
    "Branch summary failure",
    "Notice when the branch summary failed; {reason} is the runtime's words.",
  ],
  summaryNothing: [
    "There is no forked branch to summarize",
    "No branch notice",
    "Notice when /fork-summary has no fork from an earlier message to summarize.",
  ],
  blockedLabel: [
    "Fork from last good message",
    "Blocked-session button",
    "Button on the card of a session that cannot continue: forks from the last reply that finished.",
  ],
});

export const FORK_SETTINGS = [
  forkExcerptChars,
  forkNest,
  forkSummarize,
  forkTreeFilter,
  forkSummarizeOnSwitch,
  ...Object.values(FORK_TEXT),
  ...HANDOFF_SETTINGS,
  ...DIRECTORIES_SETTINGS,
] as const;

export type ForkConfig = TextValues<typeof FORK_TEXT> & {
  readonly excerptChars: number;
  readonly nest: boolean;
  readonly summarize: (typeof SUMMARIZE)[number];
  readonly treeFilter: "all" | "path" | "forks";
  readonly summarizeOnSwitch: (typeof SUMMARIZE)[number];
};

export function forkConfig(get: <T>(definition: SettingDefinition<T>) => T): ForkConfig {
  return {
    ...textValues(FORK_TEXT, get),
    excerptChars: get(forkExcerptChars),
    nest: get(forkNest),
    summarize: get(forkSummarize),
    treeFilter: get(forkTreeFilter),
    summarizeOnSwitch: get(forkSummarizeOnSwitch),
  };
}
