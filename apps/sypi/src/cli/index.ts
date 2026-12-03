import { isHeadless } from "../headless/args.ts";
import { parseArguments } from "../runtime/launch-args.ts";
import { helpText } from "./help.ts";
import { SUBCOMMANDS } from "./table.ts";
import { reportUsage, UsageError, USAGE_EXIT } from "./usage.ts";
import { version } from "./version.ts";

/**
 * Handles what needs no UI: a subcommand, `--help`, `--version` and a malformed command line.
 * Returns the exit status, or `undefined` when the run goes on (headless or terminal). Loads
 * nothing of the terminal client, so these runs start at once.
 */
export async function dispatch(argv: readonly string[]): Promise<number | undefined> {
  const command = SUBCOMMANDS.find((entry) => entry.name === argv[0]);
  if (command !== undefined) {
    if (argv.slice(1).some((arg) => arg === "--help" || arg === "-h")) {
      process.stdout.write(
        `${command.summary}\nusage: ${command.usage.replaceAll("\n", "\n       ")}\n`,
      );
      return 0;
    }
    return (await command.load()).run(argv.slice(1));
  }
  if (argv.includes("--help") || argv.includes("-h")) {
    process.stdout.write(`${helpText(version())}\n`);
    return 0;
  }
  if (argv.includes("--version") || argv.includes("-v")) {
    process.stdout.write(`sypi ${version()}\n`);
    return 0;
  }
  if (isHeadless(argv)) return undefined;
  try {
    parseArguments(argv);
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    reportUsage(error);
    return USAGE_EXIT;
  }
  return undefined;
}
