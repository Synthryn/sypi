import { cutMiddle, outputLimits } from "../artifacts/output-limits.ts";
import { previewOmitted } from "../artifacts/output-spool.ts";
import type { CommandToolResult } from "../agent/file-tool-prepare.ts";

// Output is stored with line feeds escaped, so a line ends at the escaped line feed.
const ESCAPED_LINE_FEED = "\\u000a";

const inline = (text: string, address: string): string => {
  const { inlineBytes, inlineLines } = outputLimits();
  const held = text.split(ESCAPED_LINE_FEED).length;
  // A long output arrives with its middle already left out, which the size still counts.
  const left = previewOmitted(text);
  const lines = held + left.lines;
  const total = Buffer.byteLength(text) - (held - 1) * (ESCAPED_LINE_FEED.length - 1) + left.bytes;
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
  const stdoutTruncated = result.stdoutTruncated || stdout !== result.stdout;
  const stderrTruncated = result.stderrTruncated || stderr !== result.stderr;
  return {
    ...result,
    stdout,
    stderr,
    stdoutTruncated,
    stderrTruncated,
    ...(stdoutTruncated || stderrTruncated ? { original: { submissionId, effectId } } : {}),
  };
}
