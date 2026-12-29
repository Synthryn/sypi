import { isHeadless } from "../headless/args.ts";
import { parseArguments } from "../runtime/launch-args.ts";
import { helpText, lookOfProcess, modeHelp } from "./help.ts";
import { has, parse, type Parsed } from "./parse.ts";
import { reportUsage, UsageError, USAGE_EXIT } from "./usage.ts";
import { version } from "../../../../packages/runtime/src/package-version.ts";
import { versionLine } from "./version.ts";

/** A reader that stops early, as `head` does, ends the command quietly. */
function endOnClosedPipe(error: NodeJS.ErrnoException): void {
  if (error.code !== "EPIPE") throw error;
  process.exit(0);
}

/**
 * Handles what needs no UI: a mode, `--help`, `--version` and a malformed command line.
 * Returns the exit status, or `undefined` when the run goes on (headless or terminal). Loads
 * nothing of the terminal client, so these runs start at once.
 */
export async function dispatch(
  argv: readonly string[],
  /** Whether stdin and stdout are a terminal, which the interface needs. */
  terminal = true,
): Promise<number | undefined> {
  let parsed: Parsed;
  try {
    parsed = parse(argv);
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    reportUsage(error);
    return USAGE_EXIT;
  }
  const { mode } = parsed;
  // A headless run stops its turn first (headless/index.ts); everything else just ends.
  if (!isHeadless(argv) && !process.stdout.listeners("error").includes(endOnClosedPipe))
    process.stdout.on("error", endOnClosedPipe);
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
    process.stdout.write(`${versionLine()}\n`);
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
  if (!terminal) {
    process.stderr.write("sypi: no terminal: use `sypi --print`\n");
    return USAGE_EXIT;
  }
  return undefined;
}
