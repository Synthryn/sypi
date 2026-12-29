import type { FlagSpec } from "./table.ts";

/** The ways to talk without drawing the screen, besides the `--mode` protocol. */
export const PRINT_FLAGS: readonly FlagSpec[] = [
  {
    flag: "--print",
    short: "-p",
    detail:
      "Prompt words come first, then anything piped on stdin. Pair it with --json for a single JSON object.",
    section: "output",
    summary: "Run once without the UI: the prompt words, then piped input, are the prompt.",
  },
  {
    flag: "--screen-reader",
    section: "output",
    summary: "Talk in plain lines without the screen, for a screen reader.",
    detail:
      "New text is written once, a sentence at a time. Approvals and questions are numbered choices. /quit leaves. Slash commands are not available.",
  },
];
