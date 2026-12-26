import { writeStderr } from "../terminal-text.ts";

/** A command line the person got wrong: reported in one line with a hint, exit status 2. */
export class UsageError extends Error {
  /** Whether the report repeats the command's usage lines. */
  readonly usage: boolean;
  constructor(message: string, usage = true) {
    super(message);
    this.usage = usage;
  }
}

export const USAGE_EXIT = 2;

export function reportUsage(error: UsageError): void {
  writeStderr(`sypi: ${error.message}\nTry 'sypi --help' for usage.\n`);
}

export function exitIfUsage(error: unknown): void {
  if (!(error instanceof UsageError)) return;
  reportUsage(error);
  process.exit(USAGE_EXIT);
}
