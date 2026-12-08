import { commandOutputPrefix } from "../artifacts/originals.ts";
import type { CommandToolResult } from "../agent/file-tool-prepare.ts";

const MODEL_OUTPUT_BYTES = 8192;

/** A completed result as the model sees it: bounded output, with a pointer to the stored original when cut. */
export function modelCommandResult(
  result: Extract<CommandToolResult, { status: "completed" }>,
  submissionId: string,
  effectId: string,
): CommandToolResult {
  const stdout = commandOutputPrefix(result.stdout, MODEL_OUTPUT_BYTES);
  const stderr = commandOutputPrefix(result.stderr, MODEL_OUTPUT_BYTES);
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
