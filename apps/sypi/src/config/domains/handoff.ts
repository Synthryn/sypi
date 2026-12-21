import {
  boolSetting,
  intSetting,
  sensitive,
  textSetting,
  type SettingDefinition,
} from "../registry.ts";
import { textTable, textValues, type TextValues } from "../text-table.ts";

const UI = { tab: "Behaviour", group: "Handoff" } as const;

const handoffModelRole = textSetting({
  id: "handoff.modelRole",
  default: "fast",
  pattern: /^[a-z][a-z0-9-]{0,31}$/u,
  expect: "a model role name in lowercase (fast, slow, ...)",
  description:
    'The model role that writes the handoff summary (fast, slow, ...; "default" is the profile\'s own model; "none" writes a brief from the transcript on this machine, with no model request). When the profile has no model for the role, the session\'s own model writes it.',
  ui: { ...UI, label: "Summary model role" },
});
const handoffIncludeTodos = boolSetting({
  id: "handoff.includeTodos",
  default: true,
  description: "Give the summary the session's open to-do list, so it can name what is left.",
  ui: { ...UI, label: "Include to-dos" },
});
const handoffIncludeFiles = boolSetting({
  id: "handoff.includeFiles",
  default: true,
  description: "Give the summary the list of files the session changed.",
  ui: { ...UI, label: "Include changed files" },
});
const handoffMaxChars = intSetting({
  id: "handoff.maxChars",
  default: 40_000,
  min: 2_000,
  max: 56_000,
  description:
    "Most conversation text sent to the model for the summary, in characters. The oldest messages are left out first.",
  ui: { ...UI, label: "Conversation limit" },
});

const handoffTimeoutSeconds = intSetting({
  id: "handoff.timeoutSeconds",
  default: 0,
  min: 0,
  max: 3_600,
  description:
    "Seconds the model has to write the handoff summary before the attempt is cancelled and the sheet says so. 0 waits as long as it takes.",
  ui: { ...UI, label: "Summary time limit (s, 0 = none)" },
});
const handoffSaveToDisk = sensitive(
  boolSetting({
    id: "handoff.saveToDisk",
    default: false,
    description:
      "Also write the reviewed summary to a Markdown file in the workspace when the new session starts. The file is never overwritten.",
    ui: { ...UI, label: "Save summary to a file" },
  }),
);
const handoffDirectory = sensitive(
  textSetting({
    id: "handoff.directory",
    default: ".sypi/handoffs",
    pattern: /^(?!\/)(?!(?:.*\/)?\.\.(?:\/|$))[^\\]{1,200}$/u,
    expect: "a folder inside the workspace (no leading / and no ..)",
    description:
      "The workspace folder that saved handoff summaries go in, relative to the workspace root.",
    ui: { ...UI, label: "Summary folder" },
  }),
);

const HANDOFF_TEXT = textTable("handoff", UI, {
  prompt: [
    "Write a handoff summary of the conversation below so a fresh session can carry on the work without it. Be concise and concrete. Use these sections: Goal, Decisions, Files touched, Open to-dos, Next steps. Name exact file paths, commands and identifiers; leave out pleasantries and anything already finished and irrelevant.",
    "Summary prompt",
    "The instructions the model gets for writing the handoff summary.",
  ],
  focusLine: [
    "Give extra weight to: {focus}",
    "Focus line",
    "Added to the summary prompt after `/handoff <focus>`; {focus} is what was typed.",
  ],
  seedTemplate: [
    "I am continuing work from an earlier session. This is its handoff summary:\n\n{summary}\n\nReply with one short sentence saying you have the context, then wait for my next instruction.",
    "First message",
    "The first message of the new session; {summary} is the reviewed summary.",
  ],
  nameTemplate: [
    "Handoff from {title}",
    "New session name",
    "Name of the new session; {title} is the title of the session it continues.",
  ],
  title: ["Hand off to a new session", "Sheet title", "Heading of the review sheet."],
  generating: [
    "Writing the summary\u2026",
    "Generating text",
    "Shown while the model writes the summary.",
  ],
  placeholder: [
    "Edit the summary",
    "Summary placeholder",
    "Hint in the summary box when it is empty.",
  ],
  confirm: ["Start new session", "Start button", "Starts the new session with the summary."],
  cancel: ["Cancel", "Cancel button", "Closes the sheet and stays in this session."],
  failed: [
    "Could not hand off: {reason}",
    "Failure",
    "Notice and sheet text when the summary or the new session failed; {reason} is the runtime's words.",
  ],
  unavailable: [
    "This runtime cannot hand off sessions",
    "Unavailable",
    "Notice when the connected runtime has no handoff support.",
  ],
  empty: [
    "There is nothing to hand off yet",
    "Empty session",
    "Notice when the session has no conversation to summarize.",
  ],
  notice: [
    "Continuing from {title}. The original session is unchanged.",
    "New session notice",
    "Notice in the new session's transcript; {title} is the original session's title.",
  ],
  handoffFrom: [
    "handed off from \u201c{excerpt}\u201d",
    "Handed-off-from line",
    "Line under a handed-off session in the library and the tree; {excerpt} is the start of the original session's title.",
  ],
  compactLabel: [
    "Hand off instead",
    "Compaction alternative",
    "Button beside the compaction states that starts a handoff to a new session instead.",
  ],
  todosHeading: [
    "Open to-dos",
    "To-dos heading",
    "Heading of the to-do list the summary prompt receives.",
  ],
  filesHeading: [
    "Files changed",
    "Files heading",
    "Heading of the changed-file list the summary prompt receives.",
  ],
  briefGoalHeading: [
    "Goal (the opening message)",
    "Local brief goal heading",
    "Heading of the opening message in a brief written without a model (summary role none).",
  ],
  briefRecentHeading: [
    "Latest exchange",
    "Local brief recent heading",
    "Heading of the newest conversation in a brief written without a model (summary role none).",
  ],
  timedOut: [
    "The summary took longer than {seconds} s and was cancelled",
    "Time limit text",
    "Shown in the sheet when the summary hits its time limit; {seconds} is the limit.",
  ],
  saved: [
    "Summary saved to {path}",
    "Saved notice",
    "Notice after the summary was written to a file; {path} is the file, relative to the workspace.",
  ],
  saveFailed: [
    "Could not save the summary: {reason}",
    "Save failure notice",
    "Notice when writing the summary file failed; {reason} is why. The new session still starts.",
  ],
});

export const HANDOFF_SETTINGS = [
  handoffModelRole,
  handoffIncludeTodos,
  handoffIncludeFiles,
  handoffMaxChars,
  handoffTimeoutSeconds,
  handoffSaveToDisk,
  handoffDirectory,
  ...Object.values(HANDOFF_TEXT),
] as const;

export type HandoffConfig = TextValues<typeof HANDOFF_TEXT> & {
  readonly modelRole: string;
  readonly includeTodos: boolean;
  readonly includeFiles: boolean;
  readonly maxChars: number;
  readonly timeoutSeconds: number;
  readonly saveToDisk: boolean;
  readonly directory: string;
};

export function handoffConfig(get: <T>(definition: SettingDefinition<T>) => T): HandoffConfig {
  return {
    ...textValues(HANDOFF_TEXT, get),
    modelRole: get(handoffModelRole),
    includeTodos: get(handoffIncludeTodos),
    includeFiles: get(handoffIncludeFiles),
    maxChars: get(handoffMaxChars),
    timeoutSeconds: get(handoffTimeoutSeconds),
    saveToDisk: get(handoffSaveToDisk),
    directory: get(handoffDirectory),
  };
}
