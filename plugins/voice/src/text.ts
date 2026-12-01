import type { CodeBlocks } from "./config.ts";

export interface Spoken {
  readonly text: string;
  /** Whether `maxChars` cut the text short. */
  readonly truncated: boolean;
}

export interface Preparation {
  readonly codeBlocks: CodeBlocks;
  readonly codePhrase: string;
  readonly linkPhrase: string;
  readonly maxChars: number;
}

const FENCE = /^\s{0,3}(`{3,}|~{3,})\s*([^\s`]*)/u;
const SENTENCE_END = /[.!?:;,]["')\]]*$/u;

/** Fills `{lines}` and `{language}`; a block with no language drops the word cleanly. */
function codeSummary(phrase: string, lines: number, language: string): string {
  return phrase
    .replaceAll("{lines}", String(lines))
    .replaceAll("{language}", language)
    .replace(/\s+([.,!?])/gu, "$1")
    .replace(/\s{2,}/gu, " ")
    .trim();
}

function inline(line: string, options: Preparation): string {
  return line
    .replace(/!\[([^\]]*)\]\([^)]*\)/gu, (_, alt: string) => (alt.trim() === "" ? "image" : alt))
    .replace(/\[([^\]]*)\]\([^)]*\)/gu, "$1")
    .replace(/\[([^\]]*)\]\[[^\]]*\]/gu, "$1")
    .replace(/<(https?:\/\/[^>\s]+)>/gu, options.linkPhrase)
    .replace(/<\/?[A-Za-z][^>]*>/gu, " ")
    .replace(/\bhttps?:\/\/[^\s)]+/gu, options.linkPhrase)
    .replace(/`+([^`]*)`+/gu, "$1")
    .replace(/(\*\*|__)(.+?)\1/gu, "$2")
    .replace(/(^|[\s(])[*_](\S(?:.*?\S)?)[*_](?=$|[\s).,;:!?])/gu, "$1$2")
    .replace(/~~(.+?)~~/gu, "$1")
    .replace(/&nbsp;/gu, " ")
    .replace(/\\([\\`*_{}[\]()#+\-.!|>~])/gu, "$1");
}

/** Closes a spoken line so the engine pauses after it. */
const closed = (line: string): string => (SENTENCE_END.test(line) ? line : `${line}.`);

function block(fence: { language: string; body: string[] }, options: Preparation): string[] {
  if (options.codeBlocks === "skip") return [];
  if (options.codeBlocks === "read")
    return fence.body.filter((line) => line.trim() !== "").map((line) => closed(line.trim()));
  const count = fence.body.filter((line) => line.trim() !== "").length;
  return [codeSummary(options.codePhrase, count, fence.language)];
}

/**
 * Markdown as it should sound: no markup characters, links as their label, tables as rows of
 * phrases, and fenced code replaced by a spoken summary (or nothing, or read out) per `codeBlocks`.
 */
export function prepare(markdown: string, options: Preparation): Spoken {
  const lines = markdown.replaceAll("\r\n", "\n").split("\n");
  const out: string[] = [];
  let fence: { marker: string; language: string; body: string[] } | undefined;
  let inComment = false;
  for (const raw of lines) {
    if (fence) {
      const closes = new RegExp(`^\\s{0,3}${fence.marker[0]}{${fence.marker.length},}\\s*$`, "u");
      if (!closes.test(raw)) {
        fence.body.push(raw);
        continue;
      }
      out.push(...block(fence, options));
      fence = undefined;
      continue;
    }
    const opened = FENCE.exec(raw);
    if (opened) {
      fence = { marker: opened[1] ?? "```", language: opened[2] ?? "", body: [] };
      continue;
    }
    if (inComment || raw.includes("<!--")) {
      inComment = !raw.includes("-->");
      continue;
    }
    const trimmed = raw.trim();
    if (trimmed === "" || /^([-*_])(\s*\1){2,}$/u.test(trimmed)) continue;
    if (/^\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?$/u.test(trimmed)) continue;
    const cells = trimmed.startsWith("|") ? trimmed.replace(/^\||\|$/gu, "").split("|") : undefined;
    const body = (cells ? cells.map((cell) => cell.trim()).join(", ") : trimmed)
      .replace(/^#{1,6}\s+/u, "")
      .replace(/^>\s?/gu, "")
      .replace(/^([-*+]|\d+[.)])\s+(\[[ xX]\]\s+)?/u, "");
    const spoken = inline(body, options).replace(/\s+/gu, " ").trim();
    if (spoken !== "") out.push(closed(spoken));
  }
  // An unterminated fence still counts as the block it was.
  if (fence) out.push(...block(fence, options));
  return clipSentence(out.join(" "), options.maxChars);
}

/** At most `max` characters, cut at the last sentence end or space past the halfway point. */
export function clipSentence(text: string, max: number): Spoken {
  if (text.length <= max) return { text, truncated: false };
  const head = text.slice(0, max + 1);
  const sentence = Math.max(...[...head.matchAll(/[.!?](?=\s)/gu)].map((m) => m.index + 1), 0);
  const space = head.lastIndexOf(" ");
  const cut = sentence >= max / 2 ? sentence : space >= max / 2 ? space : max;
  return { text: head.slice(0, cut).trimEnd(), truncated: true };
}
