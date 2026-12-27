import { runToolsFor, inFlightKey } from "../agent/run-tools.ts";
import { sanitizeCommandOutput } from "../commands/command-review.ts";
import { OutputWindow } from "../commands/job-output.ts";
import { MAX_ACTIVITY_TEXT } from "../../../protocol/src/event-contract.ts";
import type { OpenJournal } from "../storage/journal.ts";

/**
 * What one stream of a command keeps: its start and its end. Everything kept is held several times
 * over while it is masked and stored, so this bounds the runtime's memory.
 * shortcut: the middle of a longer output is gone; spool it to disk if it must be paged.
 */
export const KEPT_STREAM_BYTES = 1024 * 1024;
const KEPT_BYTES = 8 * 1024;
const SHOWN_LINES = 20;
const ESCAPED_LINE_FEED = "\\u000a";

interface Observers {
  readonly observe: (stream: "stdout" | "stderr") => (chunk: Buffer) => void;
}

/**
 * Output observers that keep a small window of what a running command printed, in the order it
 * arrived, for its card to read. Passes every chunk on to the handover when there is one.
 */
export function watchTail(
  handover: Observers | undefined,
  journal: OpenJournal,
  submissionId: string,
  callId: string,
  redact: ((text: string) => string) | undefined,
): { onStdout?: (chunk: Buffer) => void; onStderr?: (chunk: Buffer) => void } {
  const flying = runToolsFor(journal)?.inFlight.get(inFlightKey(submissionId, callId));
  if (!flying) return {};
  const kept = new OutputWindow(KEPT_BYTES);
  flying.tail = () => {
    const { bytes } = kept.page(kept.written - KEPT_BYTES, KEPT_BYTES, false);
    const { text } = sanitizeCommandOutput(bytes.toString("utf8"), true, redact);
    const last = text
      .split(ESCAPED_LINE_FEED)
      .slice(-SHOWN_LINES - 1)
      .join(ESCAPED_LINE_FEED);
    if (last.length <= MAX_ACTIVITY_TEXT) return last;
    // Whole lines where one fits; a single longer line keeps its end.
    const cut = last.slice(-MAX_ACTIVITY_TEXT);
    const line = cut.indexOf(ESCAPED_LINE_FEED);
    return line < 0 ? cut : cut.slice(line + ESCAPED_LINE_FEED.length);
  };
  const observer = (stream: "stdout" | "stderr"): ((chunk: Buffer) => void) => {
    const forward = handover?.observe(stream);
    return (chunk) => {
      kept.append(chunk);
      forward?.(chunk);
    };
  };
  return { onStdout: observer("stdout"), onStderr: observer("stderr") };
}
