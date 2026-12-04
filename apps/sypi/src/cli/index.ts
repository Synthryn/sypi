import { isHeadless } from "../headless/args.ts";
import { parseArguments } from "../runtime/launch-args.ts";
import { helpText, lookOfProcess, modeHelp } from "./help.ts";
import { has, parse, textOf, type Parsed } from "./parse.ts";
import { reportUsage, UsageError, USAGE_EXIT } from "./usage.ts";
import { version, versionLine } from "./version.ts";

/**
 * Handles what needs no UI: a mode, `--help`, `--version` and a malformed command line.
 * Returns the exit status, or `undefined` when the run goes on (headless or terminal). Loads
 * nothing of the terminal client, so these runs start at once.
 */
export async function dispatch(argv: readonly string[]): Promise<number | undefined> {
  let parsed: Parsed;
  try {
    parsed = parse(argv);
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    reportUsage(error);
    return USAGE_EXIT;
  }
  const { mode } = parsed;
  const asked = parsed.given.find((entry) => entry.spec.flag === "--help");
  if (asked !== undefined) {
    const topic = typeof asked.value === "string" ? asked.value : undefined;
    try {
      process.stdout.write(`${helpText(version(), lookOfProcess(), topic)}\n`);
    } catch (error) {
      if (!(error instanceof UsageError)) throw error;
      reportUsage(error);
      return USAGE_EXIT;
    }
    return 0;
  }
  if (has(parsed, "--version")) {
    process.stdout.write(
      `${await versionLine({ config: textOf(parsed, "--config-file"), workspace: textOf(parsed, "--workspace") })}\n`,
    );
    return 0;
  }
  if (mode?.spec.mode !== undefined) {
    // Only as the first token: later it may be a value of the mode, which refuses it as an unknown option.
    if (mode.args[0] === "--help" || mode.args[0] === "-h") {
      process.stdout.write(`${modeHelp(mode.spec, lookOfProcess())}\n`);
      return 0;
    }
    return (await mode.spec.mode.load()).run([...mode.before, ...mode.args]);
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
