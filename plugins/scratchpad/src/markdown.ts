import type { Configuration } from "./config.ts";

type Look = Pick<
  Configuration,
  "renderMarkdown" | "bulletGlyph" | "doneGlyph" | "todoGlyph" | "quoteGlyph"
>;

/** One line of notes as it reads: list markers and boxes as glyphs, emphasis, code spans and link targets spelled out. */
function line(raw: string, look: Look): string {
  return raw
    .replace(/^(\s*)[-*+]\s+\[[xX]\]\s/u, `$1${look.doneGlyph} `)
    .replace(/^(\s*)[-*+]\s+\[ \]\s/u, `$1${look.todoGlyph} `)
    .replace(/^(\s*)[-*+]\s+/u, `$1${look.bulletGlyph} `)
    .replace(/^\s*>\s?/u, `${look.quoteGlyph} `)
    .replace(/(\*\*|__)(.+?)\1/gu, "$2")
    .replace(/`([^`]+)`/gu, "$1")
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/gu, "$1 ($2)");
}

/**
 * A pad as text nodes: each heading, paragraph and fenced block is one chunk (the client draws a
 * fenced chunk as code), at most `max` of them; the rest joins the last. Without `renderMarkdown`
 * the text is one chunk as written.
 */
export function chunks(text: string, look: Look, max: number): string[] {
  if (text.trim() === "") return [];
  if (!look.renderMarkdown) return [text];
  const out: string[] = [];
  let paragraph: string[] = [];
  let fence: string[] | undefined;
  const flush = () => {
    if (paragraph.length > 0) out.push(paragraph.join("\n"));
    paragraph = [];
  };
  for (const raw of text.split("\n")) {
    if (fence !== undefined) {
      fence.push(raw);
      if (raw.trimStart().startsWith("```")) {
        out.push(fence.join("\n"));
        fence = undefined;
      }
    } else if (raw.trimStart().startsWith("```")) {
      flush();
      fence = [raw.trimStart()];
    } else if (raw.trim() === "") flush();
    else if (/^#{1,6}\s/u.test(raw)) {
      flush();
      out.push(line(raw.replace(/^#{1,6}\s+/u, "").replace(/\s+#+\s*$/u, ""), look));
    } else paragraph.push(line(raw, look));
  }
  flush();
  // An unclosed fence is code to the end of the pad.
  if (fence !== undefined) out.push(fence.join("\n"));
  return out.length <= max ? out : [...out.slice(0, max - 1), out.slice(max - 1).join("\n")];
}
