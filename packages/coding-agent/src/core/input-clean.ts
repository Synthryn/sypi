const ESC = String.fromCharCode(0x1b);
const BEL = String.fromCharCode(0x07);

// Cleaner for USER input. Deliberately distinct from output-clean.ts (assistant
// prose): users keep articles (the/an) and politeness words are treated as
// filler (please/kindly), while assistant prose drops articles and never strips
// them from a user's typed words. Word lists and whitespace rules are per-side
// on purpose; keep them in sync only when both change behavior together.

const ANSI = new RegExp(
  `${ESC}\\][\\s\\S]*?(?:${BEL}|${ESC}\\\\)|${ESC}\\[[0-9;?=><!]*[ -/]*[@-~]`,
  "g",
);

export const INPUT_FILLER_WORDS: readonly string[] = [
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

const FILLER = new RegExp(`\\b(?:${INPUT_FILLER_WORDS.join("|")})\\b`, "gi");
const MASK = String.fromCharCode(0x00);
const CODE_SPAN = /```[\s\S]*?```|`[^`]*`/g;

export function stripInputAnsi(text: string): string {
  return text.replace(ANSI, "");
}

function compressInputProse(text: string): string {
  return text
    .replace(FILLER, "")
    .replace(/[^\S\n]{2,}/g, " ")
    .replace(/[^\S\n]+([,.;:!?])/g, "$1")
    .replace(/[^\S\n]+$/gm, "")
    .replace(/^[^\S\n]+/, "");
}

export function compressInputFiller(text: string): string {
  const spans: string[] = [];
  const masked = text.replace(CODE_SPAN, (span) => {
    spans.push(span);
    return `${MASK}${spans.length - 1}${MASK}`;
  });
  const compressed = compressInputProse(masked);
  return compressed.replace(
    new RegExp(`${MASK}(\\d+)${MASK}`, "g"),
    (_whole, index: string) => spans[Number(index)] ?? "",
  );
}

export function cleanInteractiveInput(text: string, filler: boolean): string {
  const stripped = stripInputAnsi(text);
  return filler ? compressInputFiller(stripped) : stripped;
}
