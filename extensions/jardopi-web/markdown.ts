/**
 * jardopi-web/markdown — tiny HTML→markdown serializer for token-efficient
 * output. It runs on readability-cleaned article HTML (a small, sanitized tag
 * set), so a staged regex pipeline is sufficient — no DOM dependency.
 */

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  hellip: "…",
  mdash: "—",
  ndash: "–",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
  copy: "©",
  trade: "™",
  reg: "®",
};

/** Decode numeric and common named HTML entities. */
export function decodeEntities(text: string): string {
  return text
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) => safeCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => safeCodePoint(Number.parseInt(dec, 10)))
    .replace(/&([a-zA-Z]+);/g, (whole, name: string) => NAMED_ENTITIES[name] ?? whole);
}

function safeCodePoint(code: number): string {
  try {
    return String.fromCodePoint(code);
  } catch {
    return "";
  }
}

function stripTags(html: string): string {
  return html.replace(/<[^>]*>/g, "");
}

function isHttpUrl(candidate: string): boolean {
  return candidate.startsWith("http://") || candidate.startsWith("https://");
}

/** Convert readability-cleaned HTML to compact markdown. */
export function htmlToMarkdown(html: string): string {
  let out = html.replace(/<!--[\s\S]*?-->/g, "");

  // 1. Protect <pre> blocks as fenced code, restored after whitespace squeeze.
  const fences: string[] = [];
  out = out.replace(/<pre[^>]*>([\s\S]*?)<\/pre>/gi, (_, body: string) => {
    const code = decodeEntities(stripTags(body)).replace(/^\n+|\n+$/g, "");
    fences.push(`\`\`\`\n${code}\n\`\`\``);
    return `\n\n%%FENCE${fences.length - 1}%%\n\n`;
  });

  // 2. Inline constructs.
  out = out.replace(
    /<code[^>]*>([\s\S]*?)<\/code>/gi,
    (_, body: string) => `\`${stripTags(body)}\``,
  );
  out = out.replace(/<img[^>]*>/gi, (tag) => {
    const alt = /alt="([^"]*)"/i.exec(tag)?.[1] ?? "";
    const src = /src="([^"]*)"/i.exec(tag)?.[1] ?? "";
    if (isHttpUrl(src)) return `![${alt}](${src})`;
    return alt;
  });
  out = out.replace(
    /<a\s[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi,
    (_, href: string, body: string) => {
      const text = stripTags(body).trim();
      if (text === "") return "";
      return isHttpUrl(href) ? `[${text}](${href})` : text;
    },
  );
  out = out.replace(/<\/?(?:strong|b)(?:\s[^>]*)?>/gi, "**");
  out = out.replace(/<\/?(?:em|i)(?:\s[^>]*)?>/gi, "*");

  // 3. Block constructs.
  out = out.replace(/<h([1-6])[^>]*>/gi, (_, level: string) => `\n\n${"#".repeat(Number(level))} `);
  out = out.replace(/<\/h[1-6]>/gi, "\n\n");
  out = out.replace(/<li[^>]*>/gi, "\n- ");
  out = out.replace(/<blockquote[^>]*>/gi, "\n\n> ");
  out = out.replace(/<br\s*\/?>/gi, "\n");
  out = out.replace(/<\/(?:td|th)>/gi, " | ");
  out = out.replace(/<\/tr>/gi, "\n");
  out = out.replace(
    /<\/(?:p|div|section|article|figure|figcaption|ul|ol|table|blockquote)>/gi,
    "\n\n",
  );

  // 4. Drop every remaining tag, decode entities, squeeze whitespace.
  out = decodeEntities(stripTags(out));
  out = out
    .split("\n")
    .map((line) => line.replace(/[ \t]+/g, " ").trimEnd())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  // 5. Restore protected code fences.
  out = out.replace(/%%FENCE(\d+)%%/g, (_, index: string) => fences[Number(index)] ?? "");
  return out;
}

/** Collapse whitespace-heavy plain text (PDF/text output) without mangling lines. */
export function squeezeText(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/[ \t]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export interface Capped {
  text: string;
  truncated: boolean;
  totalChars: number;
}

/** Cap output length with an explicit, actionable truncation marker. */
export function capChars(text: string, maxChars: number): Capped {
  if (text.length <= maxChars) return { text, truncated: false, totalChars: text.length };
  const kept = text.slice(0, maxChars);
  return {
    text: `${kept}\n\n[truncated: showing ${maxChars} of ${text.length} chars — refetch with a higher maxChars for more]`,
    truncated: true,
    totalChars: text.length,
  };
}
