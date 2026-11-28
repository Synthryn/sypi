const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  hellip: "…",
  mdash: "—",
  ndash: "–",
  rarr: "→",
  larr: "←",
};
const decode = (text: string) =>
  text.replace(/&(#x[\da-f]+|#\d+|[a-z]+);/giu, (whole, name: string) => {
    if (name.startsWith("#")) {
      const code =
        name[1]?.toLowerCase() === "x" ? parseInt(name.slice(2), 16) : Number(name.slice(1));
      return Number.isInteger(code) && code > 0 && code < 0x110000
        ? String.fromCodePoint(code)
        : whole;
    }
    return ENTITIES[name.toLowerCase()] ?? whole;
  });

/**
 * A documentation page as Markdown-ish text: the `<main>` part (all of it when there is none),
 * headings as `#`, code blocks fenced, list items as `-`, everything else as plain lines.
 * A page cut mid-tag is fine: the open tag is dropped.
 */
export function htmlToMarkdown(html: string): string {
  const start = html.search(/<main[\s>]/iu);
  let body = start >= 0 ? html.slice(start) : html;
  const end = body.search(/<\/main>/iu);
  if (end >= 0) body = body.slice(0, end);
  body = body
    .replace(/<!--[\s\S]*?(?:-->|$)/gu, "")
    .replace(/<(script|style|svg|nav|noscript|template|button)\b[\s\S]*?(?:<\/\1>|$)/giu, "")
    .replace(/<pre\b[^>]*>([\s\S]*?)(?:<\/pre>|$)/giu, (_, inner: string) => {
      const code = decode(inner.replace(/<[^>]*>/gu, ""));
      return `\n\n\`\`\`\n${code.replace(/\n+$/u, "")}\n\`\`\`\n\n`;
    })
    .replace(/<h([1-6])\b[^>]*>([\s\S]*?)(?:<\/h\1>|$)/giu, (_, level: string, inner: string) => {
      const title = inner
        .replace(/<[^>]*>/gu, "")
        .replace(/\s+/gu, " ")
        .trim();
      return title === "" ? "" : `\n\n${"#".repeat(Number(level))} ${title}\n\n`;
    })
    .replace(/<\/?code\b[^>]*>/giu, "`")
    .replace(/<li\b[^>]*>/giu, "\n- ")
    .replace(
      /<\/?(?:p|div|section|article|br|tr|ul|ol|dl|dt|dd|table|details|summary|header|footer)\b[^>]*>/giu,
      "\n",
    )
    .replace(/<[^>]*(?:>|$)/gu, "");
  return decode(body)
    .split("\n")
    .map((line) => line.replace(/[ \t]+$/u, ""))
    .join("\n")
    .replace(/(^|\n)([ \t]*\n){2,}/gu, "$1\n")
    .trim();
}
