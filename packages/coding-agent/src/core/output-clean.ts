/**
 * Deterministic, removal-only cleanup for unsigned assistant prose.
 *
 * Code spans and signed provider text are preserved exactly. This runs before
 * session persistence, so later turns see the same text users see in history.
 *
 * Deliberately distinct from input-clean.ts (user input): assistant prose
 * drops articles (the/an/very/quite) for token economy, while user input keeps
 * them and instead treats politeness words as filler. The word lists and
 * whitespace regexes differ per side on purpose.
 */

const DROPPABLE_WORDS = [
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
] as const;

const DROPPABLE = new RegExp(`(?<!-)\\b(?:${DROPPABLE_WORDS.join("|")})\\b(?!-)[^\\S\\n]?`, "gi");
const MASK = String.fromCharCode(0);
const CODE_SPAN = /```[\s\S]*?```|`[^`]*`/g;
const INDENTED_LINE = /^(?: {4}|\t)/;
const BLANK_LINE = /^\s*$/;

function cleanProse(text: string): string {
  return text
    .replace(DROPPABLE, "")
    .replace(/(\S)[^\S\n]{2,}/g, "$1 ")
    .replace(/(\S)[^\S\n]+([,.;:!?])/g, "$1$2")
    .replace(/[^\S\n]+$/gm, "")
    .replace(/^[^\S\n]+/, "");
}

function maskIndentedBlocks(text: string, mask: (span: string) => string): string {
  const lines = text.split("\n");
  const output: string[] = [];
  let index = 0;
  while (index < lines.length) {
    const previousBlank = index === 0 || BLANK_LINE.test(lines[index - 1] ?? "");
    if (previousBlank && INDENTED_LINE.test(lines[index] ?? "")) {
      const start = index;
      while (index < lines.length && INDENTED_LINE.test(lines[index] ?? "")) index++;
      output.push(mask(lines.slice(start, index).join("\n")));
      continue;
    }
    output.push(lines[index] ?? "");
    index++;
  }
  return output.join("\n");
}

export function cleanAssistantText(text: string): string {
  const spans: string[] = [];
  const mask = (span: string): string => {
    spans.push(span);
    return `${MASK}${spans.length - 1}${MASK}`;
  };
  const masked = maskIndentedBlocks(text.replace(CODE_SPAN, mask), mask);
  const restore = new RegExp(`${MASK}(\\d+)${MASK}`, "g");
  let result = cleanProse(masked);
  while (result.includes(MASK)) {
    const next = result.replace(restore, (_whole, value: string) => spans[Number(value)] ?? "");
    if (next === result) break;
    result = next;
  }
  return result;
}

function isCleanableText(
  value: unknown,
): value is { type: "text"; text: string; textSignature?: undefined } {
  if (typeof value !== "object" || value === null) return false;
  const part = value as { type?: unknown; text?: unknown; textSignature?: unknown };
  return part.type === "text" && typeof part.text === "string" && part.textSignature === undefined;
}

/** Return undefined when every part must remain byte-identical. */
export function cleanAssistantContent(content: readonly unknown[]): unknown[] | undefined {
  let changed = false;
  const next = content.map((part) => {
    if (!isCleanableText(part)) return part;
    const text = cleanAssistantText(part.text);
    if (text === part.text) return part;
    changed = true;
    return { ...part, text };
  });
  return changed ? next : undefined;
}
