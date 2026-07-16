/**
 * jardopi-inclean/clean — the pure input-cleaning transforms.
 *
 * Two deterministic passes: `stripAnsi` removes terminal escape sequences (a
 * terminal paste carries them), and `compressFiller` drops filler words from
 * prose while leaving code spans verbatim. Both are pure string rules — no
 * clock, no randomness, no model call — so the same input always maps to the
 * same output. That determinism is what keeps the `input`-event rewrite
 * cache-safe (a stable prefix on every replay).
 */

// ESC / BEL injected via char codes so no control characters sit in this source
// (keeps the ANSI matcher off the control-char lint + glyph gate).
const ESC = String.fromCharCode(0x1b);
const BEL = String.fromCharCode(0x07);

/**
 * ANSI/VT matcher, rebuilt at runtime so the control bytes never appear as regex
 * literals. Two forms cover the paste-noise cases:
 *   - OSC:  ESC ] … (BEL | ST) — liberal body, so a window title with spaces goes.
 *   - CSI:  ESC [ params intermediates final — SGR colours, cursor moves, etc.
 */
const ANSI = new RegExp(
  `${ESC}\\][\\s\\S]*?(?:${BEL}|${ESC}\\\\)|${ESC}\\[[0-9;?=><!]*[ -/]*[@-~]`,
  "g",
);

/** Strip ANSI/VT escape sequences. Idempotent. */
export function stripAnsi(text: string): string {
  return text.replace(ANSI, "");
}

/**
 * Whole-word filler/hedge/pleasantry words removed by `compressFiller`
 * (case-insensitive). Deliberately conservative — every entry is a word whose
 * removal leaves meaning intact — because filler-compress edits the user's
 * actual words (hence opt-in).
 */
export const FILLER_WORDS: readonly string[] = [
  "just",
  "really",
  "basically",
  "actually",
  "simply",
  "literally",
  "honestly",
  "essentially",
  "please",
  "kindly",
];

const FILLER = new RegExp(`\\b(?:${FILLER_WORDS.join("|")})\\b`, "gi");

// Opaque placeholder wrapping a masked code span (a NUL never appears in a
// prompt); built at runtime so no control char sits in a regex literal.
const MASK = String.fromCharCode(0x00);
const CODE_SPAN = /```[\s\S]*?```|`[^`]*`/g;

/** Drop filler words from prose and tidy the whitespace their removal leaves. */
function compressProse(text: string): string {
  return text
    .replace(FILLER, "")
    .replace(/[^\S\n]{2,}/g, " ") // collapse runs of spaces/tabs, never newlines
    .replace(/[^\S\n]+([,.;:!?])/g, "$1") // drop space before punctuation
    .replace(/[^\S\n]+$/gm, "") // trim trailing inline whitespace per line
    .replace(/^[^\S\n]+/, ""); // drop a leading space left by a start-of-text filler
}

/**
 * Remove filler words from prose while preserving code verbatim: fenced blocks
 * (```…```) and inline spans (`…`) are masked out before tidying and restored
 * after, so a pasted log or snippet is never mangled and its bordering spaces
 * (and any filler-looking token inside it) survive.
 */
export function compressFiller(text: string): string {
  const spans: string[] = [];
  const masked = text.replace(CODE_SPAN, (span) => {
    spans.push(span);
    return `${MASK}${spans.length - 1}${MASK}`;
  });
  const compressed = compressProse(masked);
  return compressed.replace(
    new RegExp(`${MASK}(\\d+)${MASK}`, "g"),
    (_whole, index: string) => spans[Number(index)] ?? "",
  );
}

/** Options for {@link cleanInput}. */
export interface CleanOptions {
  /** When true, also run the filler-compress pass over prose (profile default: on). */
  filler: boolean;
}

/** ANSI-strip always; filler-compress only when enabled. Deterministic. */
export function cleanInput(text: string, opts: CleanOptions): string {
  const stripped = stripAnsi(text);
  return opts.filler ? compressFiller(stripped) : stripped;
}
