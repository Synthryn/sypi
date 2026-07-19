/**
 * jardopi-caveman/compress — the pure caveman-prose compressor for the model's
 * own output.
 *
 * A single deterministic pass drops caveman-droppable words (articles + hedge
 * fillers) from prose and tidies the whitespace their removal leaves. It is
 * REMOVAL-ONLY: no word is ever abbreviated or rewritten, and code spans are
 * masked out first, so identifiers, line-numbers, paths, and error strings are
 * never touched. That is the whole reason LLMLingua-style compression was
 * killed — mangled exact strings — and why this stays conservative: the same
 * input always maps to the same output, and anything code-shaped survives byte
 * for byte.
 */
import type { Profile } from "../../core/index.ts";

/**
 * Whole-word caveman-droppable words (case-insensitive): articles + hedge
 * fillers whose removal leaves technical meaning intact. Deliberately excludes
 * the single-letter article "a" — a bare "a" is a plausible identifier/option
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

// A droppable word (whole-word) plus one horizontal space it leaves behind, so
// no orphan space survives — including at a line start, where a bare per-line
// trim would instead eat markdown list/quote indentation.
const DROPPABLE = new RegExp(`\\b(?:${CAVEMAN_WORDS.join("|")})\\b[^\\S\\n]?`, "gi");

// Opaque placeholder wrapping a masked code span (a NUL never appears in model
// prose); built at runtime so no control char sits in a regex literal.
const MASK = String.fromCharCode(0x00);
const CODE_SPAN = /```[\s\S]*?```|`[^`]*`/g;

/** Drop caveman words from prose and tidy the whitespace their removal leaves. */
function compressProse(text: string): string {
  return text
    .replace(DROPPABLE, "")
    .replace(/(\S)[^\S\n]{2,}/g, "$1 ") // collapse INTERNAL space runs; keep leading indentation
    .replace(/(\S)[^\S\n]+([,.;:!?])/g, "$1$2") // drop mid-line space before punctuation
    .replace(/[^\S\n]+$/gm, "") // trim trailing inline whitespace per line
    .replace(/^[^\S\n]+/, ""); // drop a leading space left at start of text
}

/**
 * Compress one prose string while preserving code verbatim: fenced blocks
 * (```…```) and inline spans (`…`) are masked out before the pass and restored
 * after, so a snippet or its bordering spaces — and any droppable-looking token
 * inside it — are never mangled.
 */
export function compressText(text: string): string {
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

/** A compressible assistant text part: `type:"text"` with no binding signature. */
function isCompressibleText(
  part: unknown,
): part is { type: "text"; text: string; textSignature?: undefined } {
  return (
    typeof part === "object" &&
    part !== null &&
    (part as { type?: unknown }).type === "text" &&
    typeof (part as { text?: unknown }).text === "string" &&
    // A signed text part is bound to its exact bytes for provider replay — leave
    // it verbatim rather than invalidate the signature.
    (part as { textSignature?: unknown }).textSignature === undefined
  );
}

/**
 * Compress the text parts of an assistant message's content, leaving toolCall,
 * thinking, and signed-text parts untouched. Returns a new content array when
 * anything changed, else undefined (so the caller can skip replacing a message
 * that would be identical).
 */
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

/**
 * The profile shape this extension reads. A superset of the core {@link Profile}:
 * the `caveman.output` toggle is stored under the profile without a core schema
 * field (the profile store preserves unknown keys), so the read lives here.
 */
export type CavemanProfileView = { caveman?: { output?: boolean } };

/** Whether caveman output-compression is on for a profile (default OFF — on only when explicitly true). */
export function cavemanOutputEnabled(profile: (Profile & CavemanProfileView) | undefined): boolean {
  return profile?.caveman?.output === true;
}
