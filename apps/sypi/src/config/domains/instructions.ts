import { boolSetting, type ReadSetting } from "../registry.ts";
import { textTable, textValues, type TextValues } from "../text-table.ts";

const UI = { tab: "Interface", group: "Instruction preview" } as const;

const INSTRUCTIONS_TEXT = textTable("instructions", UI, {
  title: ["Next-request instructions", "Title", "Heading of the composed instruction preview."],
  scope: [
    "Current draft/configuration snapshot · not an admitted task or a future request",
    "Scope note",
    "Line that says what the preview is.",
  ],
  reading: ["Reading the composed instructions", "Reading", "Shown while the runtime is asked."],
  unsupported: [
    "This runtime cannot preview instructions",
    "Unsupported",
    "Shown when the runtime offers no instruction preview.",
  ],
  unavailable: [
    "Instruction preview unavailable",
    "Unavailable",
    "Shown when the runtime has nothing to preview.",
  ],
  refused: [
    "Instruction preview refused or unavailable",
    "Refused",
    "Shown when the runtime refused the preview.",
  ],
  status: ["Snapshot only · server checks each read", "Status", "Line under a shown preview."],
  revision: [
    "Settings revision {revision} · {skills} skills · used by this client's next message; sent and queued messages keep their captured instructions",
    "Revision line",
    "Which settings the preview describes; {revision} and {skills}.",
  ],
  sourcesHeading: ["Sources", "Sources heading", "Heading over the preview's sources."],
  sourceLine: ["{kind}: {id}", "Source line", "One source; {kind} and {id}."],
  revisionsHeading: [
    "Profile revisions (in returned order):",
    "Revisions heading",
    "Heading over the profile revisions.",
  ],
  revisionLine: [
    "{profile}: {status} {revision}",
    "Revision entry",
    "One profile revision; {profile}, {status} and {revision}.",
  ],
  revisionsUnavailable: [
    "Profile revisions unavailable",
    "Revisions unavailable",
    "Shown when no revision could be read.",
  ],
  close: ["Close", "Close button", "Button that closes the preview."],
  hints: [
    "{refresh} refresh  {up}/{down} scroll  {pageUp}/{pageDown} page  Esc close",
    "Hints",
    "Key hints at the bottom of the preview; {refresh}, {up} and the other names become the keys set for them.",
  ],
  keyRefresh: ["r", "Refresh key", "Reads the preview again."],
  keyUseUnread: ["u", "Use unread files key", "Turns on the sources whose files are not read."],
  unreadLine: [
    "Not read: {sources}.  Press {useUnread} to turn them on.",
    "Unread files line",
    "Line naming rule files that exist but are not read; {sources} is the list, {useUnread} the key that turns them on. Two spaces part the sentences: the one with an empty key goes.",
  ],
  keyUp: ["arrowup", "Scroll up key", "Scrolls the preview up a line."],
  keyDown: ["arrowdown", "Scroll down key", "Scrolls the preview down a line."],
  keyPageUp: ["pageup", "Page up key", "Scrolls the preview up a page."],
  keyPageDown: ["pagedown", "Page down key", "Scrolls the preview down a page."],
});

const showSources = boolSetting({
  id: "instructions.showSources",
  default: true,
  description: "List the sources and profile revisions under the composed instructions.",
  ui: { ...UI, label: "Show sources" },
});

export const INSTRUCTIONS_SETTINGS = [...Object.values(INSTRUCTIONS_TEXT), showSources];

export type InstructionsConfig = TextValues<typeof INSTRUCTIONS_TEXT> & {
  readonly showSources: boolean;
};

export function instructionsConfig(get: ReadSetting): InstructionsConfig {
  return { ...textValues(INSTRUCTIONS_TEXT, get), showSources: get(showSources) };
}
