import { setImmediate as nextTurn } from "node:timers/promises";
import { sanitizeCommandOutput } from "../commands/command-review.ts";
import { openKeyAt } from "../commands/job-output.ts";
import { outputLimits } from "../artifacts/output-limits.ts";
import { outputPreview, type FullStream, type OutputSegments } from "../artifacts/output-spool.ts";

/** About how much of a stream is masked at a time, which bounds what masking copies. */
const SEGMENT_BYTES = 256 * 1024;
/** How much on each side of a cut is masked both ways to show the cut splits no secret. */
const BOUNDARY_BYTES = 4096;
const LINE_FEED = 0x0a;

/** Just after the first line end at or past `at`; the end of `raw` when there is none. */
const lineAfter = (raw: Buffer, at: number): number => {
  const found = raw.indexOf(LINE_FEED, Math.max(0, at - 1));
  return found < 0 ? raw.length : found + 1;
};

/**
 * `raw` in pieces that can be masked on their own: cut after a line, never inside a private key,
 * and only where masking the two sides apart gives what masking them together does.
 * shortcut: a secret pattern reaching further than 4 KiB across lines can be split at a cut.
 */
function* pieces(raw: Buffer, mask: (text: string) => string): Generator<string> {
  let start = 0;
  while (start < raw.length) {
    let end = lineAfter(raw, start + SEGMENT_BYTES);
    // Each refused cut moves on twice as far, so output that refuses every cut is not rescanned
    // once per line.
    for (let step = BOUNDARY_BYTES; end < raw.length; step *= 2) {
      // latin1 keeps one character per byte, so indexes are offsets.
      const piece = raw.toString("latin1", start, end);
      if (openKeyAt(piece) === piece.length) {
        const from = Math.max(
          start,
          raw.lastIndexOf(LINE_FEED, Math.max(0, end - BOUNDARY_BYTES)) + 1,
        );
        const to = lineAfter(raw, end + BOUNDARY_BYTES);
        const left = raw.toString("utf8", from, end);
        const right = raw.toString("utf8", end, to);
        if (mask(left + right) === mask(left) + mask(right)) break;
      }
      end = lineAfter(raw, end + step);
    }
    yield raw.toString("utf8", start, end);
    start = end;
  }
}

/**
 * One output stream in its stored form: masked and control-escaped a piece at a time. `text` is all
 * of it, or its start and end with `full` giving the whole again for the store.
 */
export interface CommandStream {
  readonly text: string;
  readonly redacted: boolean;
  readonly transformed: boolean;
  readonly truncated: boolean;
  readonly full: FullStream | undefined;
}

export async function commandStream(
  raw: Buffer,
  redact: ((text: string) => string) | undefined,
): Promise<CommandStream> {
  let redacted = false;
  let transformed = false;
  let truncated = false;
  const mask = (text: string): string => sanitizeCommandOutput(text, false, redact).text;
  const full: OutputSegments = function* () {
    for (const piece of pieces(raw, mask)) {
      const clean = sanitizeCommandOutput(piece, true, redact);
      redacted ||= clean.redacted;
      transformed ||= clean.transformed;
      truncated ||= clean.truncated;
      yield clean.text;
    }
  };
  // The redactor also masks a secret where it appears bare, so it has to have seen every piece
  // before the first one is kept.
  if (redact && raw.length > SEGMENT_BYTES) for (const _ of full()) await nextTurn();
  const { text, whole, bytes } = await outputPreview(full);
  truncated ||= bytes > outputLimits().maxBytes;
  return {
    text,
    redacted,
    transformed,
    truncated,
    full: whole ? undefined : { segments: full, bytes },
  };
}

/** Both streams of a finished run as a stored result records them, and those to keep in full. */
export async function capturedStreams(
  output: {
    readonly stdout: Buffer;
    readonly stderr: Buffer;
    readonly stdoutTruncated: boolean;
    readonly stderrTruncated: boolean;
  },
  redact: ((text: string) => string) | undefined,
) {
  const stdout = await commandStream(output.stdout, redact);
  const stderr = await commandStream(output.stderr, redact);
  return {
    captured: {
      stdout: stdout.text,
      stderr: stderr.text,
      stdoutRedacted: stdout.redacted,
      stderrRedacted: stderr.redacted,
      stdoutTransformed: stdout.transformed,
      stderrTransformed: stderr.transformed,
      stdoutTruncated: output.stdoutTruncated || stdout.truncated,
      stderrTruncated: output.stderrTruncated || stderr.truncated,
    },
    full: stdout.full || stderr.full ? { stdout: stdout.full, stderr: stderr.full } : undefined,
  };
}
