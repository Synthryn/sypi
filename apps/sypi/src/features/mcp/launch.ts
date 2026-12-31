import { shellWord } from "../../../../../packages/runtime/src/commands/command-summary.ts";
import { showForApproval } from "../../../../../packages/runtime/src/redaction/hidden-text.ts";

/** One word of a list as a person approves it: quoted where its borders would not show, hidden characters written out. */
export const shownWord = (word: string): string => showForApproval(shellWord(word));

/** The command a server is started with, each argument told apart. */
export const launchLine = (command: string, argv: readonly string[]): string =>
  [command, ...argv].map(shownWord).join(" ");
