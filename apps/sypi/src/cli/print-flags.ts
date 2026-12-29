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
    flag: "--linear",
    section: "output",
    default: "off",
    setting: "appearance.linear",
    summary: "Run the app in linear mode for a screen reader: plain lines, nothing drawn.",
    detail:
      "The same app and keys as on screen. The focused control, replies, tool calls, approvals and questions are written as lines. Needs a newer SyTUI than 0.1.0-alpha.1.",
  },
  {
    flag: "--screen-reader",
    section: "output",
    summary: "Talk in plain lines without the screen, for a screen reader.",
    detail:
      "New text is written once, a sentence at a time. Approvals and questions are numbered choices. /quit leaves. Slash commands are not available.",
  },
];
