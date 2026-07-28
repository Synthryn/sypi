/**
 * jardopi-caveman/compress: the pure caveman-prose compressor for the model's
 * own output.
 *
 * A single deterministic pass drops caveman-droppable words (articles + hedge
 * fillers) and tidies the whitespace left behind. Removal-only: code spans are
 * masked first, so identifiers, paths, and error strings are never touched —
 * the same input always maps to the same output.
 */
import type { Profile } from "../../core/index.ts";

/**
 * Whole-word caveman-droppable words (case-insensitive): articles + hedge
 * fillers whose removal leaves technical meaning intact. Deliberately excludes
 * the single-letter article "a": a bare "a" is a plausible identifier/option
 * name in prose, and removing it could change meaning.
 */
export const CAVEMAN_WORDS: readonly string[] = [
  "the",
  "an",
  "just",
  "really",
  "basically",
  "actually",
  "simply",
  "literally",
  "honestly",
  "essentially",
  "very",
  "quite",
];

// Matches a droppable word plus one trailing space (so no orphan space
// survives). Hyphen-adjacent matches are excluded — `the-thing` is a
// hyphen-joined identifier, not bare filler.
const DROPPABLE = new RegExp(`(?<!-)\\b(?:${CAVEMAN_WORDS.join("|")})\\b(?!-)[^\\S\\n]?`, "gi");

// Opaque placeholder wrapping a masked code span (a NUL never appears in model
// prose); built at runtime so no control char sits in a regex literal.
const MASK = String.fromCharCode(0x00);
const CODE_SPAN = /```[\s\S]*?```|`[^`]*`/g;

// A markdown indented-code line: four leading spaces or a leading tab. A run of
// these opening after a blank line (or the text start) is an indented code
// block; CommonMark forbids one from interrupting a paragraph, so the blank
// gate keeps ordinary wrapped/list prose compressible while real code is masked.
const INDENTED_LINE = /^(?: {4}|\t)/;
const BLANK_LINE = /^\s*$/;

function compressProse(text: string): string {
  return text
    .replace(DROPPABLE, "")
    .replace(/(\S)[^\S\n]{2,}/g, "$1 ") // collapse INTERNAL space runs; keep leading indentation
    .replace(/(\S)[^\S\n]+([,.;:!?])/g, "$1$2") // drop mid-line space before punctuation
    .replace(/[^\S\n]+$/gm, "") // trim trailing inline whitespace per line
    .replace(/^[^\S\n]+/, ""); // drop a leading space left at start of text
}

/**
 * Mask markdown indented code blocks. Runs after fenced/inline masking, whose
 * placeholder lines are never indented, so an indented code block's
 * droppable-looking tokens survive rather than being chewed as prose.
 */
function maskIndentedBlocks(text: string, mask: (span: string) => string): string {
  const lines = text.split("\n");
  const out: string[] = [];
  let i = 0;
  while (i < lines.length) {
    const prevBlank = i === 0 || BLANK_LINE.test(lines[i - 1] ?? "");
    if (prevBlank && INDENTED_LINE.test(lines[i] ?? "")) {
      const start = i;
      while (i < lines.length && INDENTED_LINE.test(lines[i] ?? "")) i++;
      out.push(mask(lines.slice(start, i).join("\n")));
    } else {
      out.push(lines[i] ?? "");
      i++;
    }
  }
  return out.join("\n");
}

/**
 * Compress one prose string while preserving code verbatim: fenced blocks,
 * inline spans, and indented code blocks are masked out before the pass and
 * restored after, so a snippet is never mangled. The restore loops because a
 * masked indented block can itself wrap a fence placeholder.
 */
export function compressText(text: string): string {
  const spans: string[] = [];
  const mask = (span: string): string => {
    spans.push(span);
    return `${MASK}${spans.length - 1}${MASK}`;
  };
  const masked = maskIndentedBlocks(text.replace(CODE_SPAN, mask), mask);
  const restore = new RegExp(`${MASK}(\\d+)${MASK}`, "g");
  let restored = compressProse(masked);
  while (restored.includes(MASK)) {
    const next = restored.replace(restore, (_whole, index: string) => spans[Number(index)] ?? "");
    if (next === restored) break; // no resolvable placeholder left, never spin
    restored = next;
  }
  return restored;
}

/** A compressible assistant text part: `type:"text"` with no binding signature. */
function isCompressibleText(
  part: unknown,
): part is { type: "text"; text: string; textSignature?: undefined } {
  return (
    typeof part === "object" &&
    part !== null &&
    (part as { type?: unknown }).type === "text" &&
    typeof (part as { text?: unknown }).text === "string" &&
    // A signed text part is bound to its exact bytes for provider replay; leave
    // it verbatim rather than invalidate the signature.
    (part as { textSignature?: unknown }).textSignature === undefined
  );
}

/** Compress text parts, leaving toolCall/thinking/signed-text untouched; undefined if nothing changed. */
export function compressAssistantContent(content: readonly unknown[]): unknown[] | undefined {
  let changed = false;
  const next = content.map((part) => {
    if (!isCompressibleText(part)) return part;
    const compressed = compressText(part.text);
    if (compressed === part.text) return part;
    changed = true;
    return { ...part, text: compressed };
  });
  return changed ? next : undefined;
}

/** `caveman.output` isn't in core's {@link Profile} schema; read defensively via this view. */
export type CavemanProfileView = { caveman?: { output?: boolean } };

/** Whether caveman output-compression is on for a profile (default OFF, on only when explicitly true). */
export function cavemanOutputEnabled(profile: (Profile & CavemanProfileView) | undefined): boolean {
  return profile?.caveman?.output === true;
}
