import { cutMiddle, outputLimits } from "../artifacts/output-limits.ts";
import type { CommandToolResult } from "../agent/file-tool-prepare.ts";

// Output is stored with line feeds escaped, so a line ends at the escaped line feed.
const ESCAPED_LINE_FEED = "\\u000a";

/** One stream cut to the inline caps, its middle replaced by a marker that says where the whole output pages. */
const inline = (text: string, address: string): string => {
  const { inlineBytes, inlineLines } = outputLimits();
  const lines = text.split(ESCAPED_LINE_FEED).length;
  const total = Buffer.byteLength(text) - (lines - 1) * (ESCAPED_LINE_FEED.length - 1);
  return cutMiddle(
    text,
    inlineBytes,
    inlineLines,
    ESCAPED_LINE_FEED,
    (omitted) =>
      `[output cut: ${total} bytes, ${lines} lines, ${omitted} bytes omitted; full output (stdout, then stderr): ${address}, page it with :N-M]`,
  );
};

/** A completed result as the model sees it: output within the inline caps, with a pointer to the stored original when cut. */
export function modelCommandResult(
  result: Extract<CommandToolResult, { status: "completed" }>,
  submissionId: string,
  effectId: string,
): CommandToolResult {
  const address = `@out/${effectId}`;
  const stdout = inline(result.stdout, address);
  const stderr = inline(result.stderr, address);
  return {
    ...result,
    stdout,
    stderr,
    stdoutTruncated: result.stdoutTruncated || stdout !== result.stdout,
    stderrTruncated: result.stderrTruncated || stderr !== result.stderr,
    ...(stdout !== result.stdout ||
    stderr !== result.stderr ||
    result.stdoutTruncated ||
    result.stderrTruncated
      ? { original: { submissionId, effectId } }
      : {}),
  };
}
