/**
 * jardopi-toolresult/ansi — deterministic ANSI / progress-noise scrub (T-213).
 *
 * rtk's SHELL_CONTROL only cleans output that flows through the rtk path; a
 * plain `bash` tool result (piped output, a NORTK command) still arrives carrying
 * colour codes and carriage-return progress redraws that waste context and
 * confuse diffing. This closes that asymmetry: a pure regex/`\r` scrub applied to
 * every result's text. It is lossless in intent (only terminal control bytes go),
 * so it is NOT flagged lossy and needs no unfold.
 *
 * The control bytes (ESC, CR, BEL) are assembled from char codes at runtime so no
 * literal control character ever sits in this source — that keeps the file clean
 * under the glyph gate and the no-control-char lint (same trick as jardopi-inclean).
 */
import type { Transform } from "./registry.ts";

const ESC = String.fromCharCode(0x1b);
const BEL = String.fromCharCode(0x07);
const CR = String.fromCharCode(0x0d);

/**
 * ANSI/VT matcher, two forms:
 *   - OSC: ESC ] … (BEL | ST)  — window-title / hyperlink sequences.
 *   - CSI: ESC [ params intermediates final — SGR colours, cursor moves, erases.
 */
const ANSI = new RegExp(
  `${ESC}\\][\\s\\S]*?(?:${BEL}|${ESC}\\\\)|${ESC}\\[[0-9;?=><!]*[ -/]*[@-~]`,
  "g",
);

/**
 * Strip terminal control noise from `text`, deterministically:
 *   1. Fold CRLF to LF so Windows line endings don't leave stray CRs.
 *   2. Collapse in-line carriage returns — a progress bar redraws a line with
 *      `\r`, so only the segment after the final CR is the rendered end state.
 *   3. Remove ANSI/VT escape sequences.
 * Idempotent: clean text passes through unchanged.
 */
export function stripControl(text: string): string {
  const unixEol = text.split(`${CR}\n`).join("\n");
  const lines = unixEol.split("\n").map((line) => {
    if (line.indexOf(CR) === -1) return line;
    const segments = line.split(CR);
    return segments[segments.length - 1] ?? "";
  });
  return lines.join("\n").replace(ANSI, "");
}

/** Whether `text` carries any control noise worth scrubbing. */
export function hasControl(text: string): boolean {
  return text.indexOf(ESC) !== -1 || text.indexOf(CR) !== -1;
}

/** The registry transform: scrub control noise; never lossy. */
export const ansiStrip: Transform = {
  name: "ansi-strip",
  match: (state) => hasControl(state.text),
  run: (state) => {
    const text = stripControl(state.text);
    return text === state.text ? undefined : { text, lossy: false };
  },
};
