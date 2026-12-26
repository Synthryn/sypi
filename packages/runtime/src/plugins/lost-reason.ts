import { showHidden } from "../redaction/hidden-text.ts";
import { Redactor } from "../redaction/redactor.ts";

const ERROR_LINE = /^(?:Uncaught )?[\w.]*(?:Error|Exception)\b/u;
/** Stack frames, the caret, closing braces and Node's version footer say nothing about the error. */
const NOISE = /^(?:at |\^|\}|Node\.js v)/u;

/** What the person reads when a plugin was lost with a call unanswered: crash and hang differ. */
export function lostReason(failure: string, stderr: Buffer): string {
  const sentence =
    failure === "plugin exited"
      ? "The plugin crashed; it starts again with the next command."
      : failure === "plugin deadline expired"
        ? "The plugin stopped responding and was stopped; it starts again with the next command."
        : `The plugin was stopped: ${failure}.`;
  const lines = stderr
    .toString("utf8")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  const last =
    lines.findLast((line) => ERROR_LINE.test(line)) ?? lines.findLast((line) => !NOISE.test(line));
  if (last === undefined) return sentence;
  // Masked before it is cut, so half a secret is never what is left.
  const readable = showHidden(new Redactor().text("log", last));
  return `${sentence} Last error: ${readable.slice(0, 300)}`;
}
