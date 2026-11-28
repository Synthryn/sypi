import { textTable } from "../text-table.ts";

/** The keys of the timeline page; each takes several chords separated by commas. */
export const REPLAY_KEYS = textTable(
  "replay",
  { tab: "Keys", group: "Session timeline" },
  {
    keyPrev: [
      "arrowleft,arrowup,h,k",
      "Previous event key",
      "Steps to the previous event; several keys separated by commas.",
    ],
    keyNext: [
      "arrowright,arrowdown,l,j",
      "Next event key",
      "Steps to the next event; several keys separated by commas.",
    ],
    keyPrevTurn: ["[", "Previous turn key", "Jumps to the first event of the previous turn."],
    keyNextTurn: ["]", "Next turn key", "Jumps to the first event of the next turn."],
    keyFirst: ["home,g", "First event key", "Selects the first event."],
    keyLast: ["end,shift+g", "Last event key", "Selects the last event."],
    keyPageUp: ["pageup", "Page up key", "Steps back by a page of events."],
    keyPageDown: ["pagedown", "Page down key", "Steps on by a page of events."],
    keyJump: [
      "enter",
      "Show key",
      "Closes the timeline and shows the selected event in the conversation.",
    ],
    keyStats: [
      "s",
      "Statistics key",
      "Switches the side panel between the event and the statistics.",
    ],
    keyMessages: ["1", "Messages key", "Shows or hides message events."],
    keyTools: ["2", "Tools key", "Shows or hides tool call events."],
    keyEdits: ["3", "Edits key", "Shows or hides file change events."],
    keyApprovals: ["4", "Approvals key", "Shows or hides approval events."],
    keyErrors: ["5", "Errors key", "Shows or hides failure events."],
  },
);
