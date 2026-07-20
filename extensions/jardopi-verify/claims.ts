/**
 * jardopi-verify/claims — deterministic detection of a "success / done" claim
 * in the model's own prose. No LLM: a positive-claim regex minus an explicit
 * failure-admission regex, so "tests still fail" or "not done yet" never reads
 * as a claim. The point is to catch the #1 documented failure — asserting
 * success without having run anything — so the positive set is deliberately
 * broad and the negative set vetoes it.
 */

/** Phrases that assert the work is verified/finished. */
const POSITIVE =
  /\b(all\s+tests?\s+pass(?:ed|ing)?|tests?\s+pass(?:ed|ing)?|passes?\b|passing\b|all\s+green|green\s+across|build\s+(?:succeed|passe)|succeed(?:s|ed)?\b|check\s+passes|everything\s+works|works\s+now|it\s+works\b|verified\b|confirmed\s+working|ready\s+to\s+merge|lgtm\b|no\s+errors?\b|all\s+set\b|\bdone\b|complete(?:d|ly)?\b|fixed\b|resolved\b)/i;

/** Admissions of failure/incompleteness that veto a positive claim. */
const NEGATIVE =
  /\b(do(?:es)?\s+not\s+pass|not\s+passing|did\s+not\s+pass|still\s+fail|fail(?:s|ed|ing)?\b|not\s+done|isn'?t\s+done|not\s+yet\s+(?:done|complete)|errors?\s+remain|remain(?:s|ing)?\s+broken|broken\b|does\s+not\s+work|doesn'?t\s+work|not\s+working|unresolved\b|couldn'?t\s+(?:run|verify))/i;

// Also treat terminal check/cross marks a model might emit as claims. Written
// as \u escapes (not literal glyphs) so the glyph gate stays clean while the
// regex still matches the real characters at runtime.
/** Check marks: U+2705, U+2713 check, U+2714 heavy check. */
const CHECK_MARK = /[\u2705\u2713\u2714]/;
/** Cross marks: U+274C cross, U+2717 ballot X. */
const CROSS_MARK = /[\u274c\u2717]/;

/**
 * True when `text` asserts success/completion and does not admit failure. Empty
 * or whitespace-only text is never a claim.
 */
export function assertsSuccess(text: string): boolean {
  if (text.trim() === "") return false;
  const negative = NEGATIVE.test(text) || CROSS_MARK.test(text);
  if (negative) return false;
  return POSITIVE.test(text) || CHECK_MARK.test(text);
}

/**
 * Join the `type:"text"` parts of an assistant message into one string. Returns
 * "" for a non-assistant message or one with no text parts (tool calls only).
 */
export function assistantText(message: unknown): string {
  if (typeof message !== "object" || message === null) return "";
  if ((message as { role?: unknown }).role !== "assistant") return "";
  const content = (message as { content?: unknown }).content;
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const item of content) {
    if (
      typeof item === "object" &&
      item !== null &&
      (item as { type?: unknown }).type === "text" &&
      typeof (item as { text?: unknown }).text === "string"
    ) {
      parts.push((item as { text: string }).text);
    }
  }
  return parts.join("\n");
}
