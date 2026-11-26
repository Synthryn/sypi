import { escapeHtml, highlight } from "./highlight.ts";

const SAFE_LINK = /^(?:https?:\/\/|mailto:)/iu;

function inline(source: string): string {
  const codes: string[] = [];
  const stashed = source
    .replaceAll("\uE000", "")
    .replace(/`([^`\n]+)`/gu, (_all, code: string) => `\uE000${codes.push(code) - 1}\uE000`);
  return escapeHtml(stashed)
    .replace(/\*\*([^*\n]+)\*\*/gu, "<strong>$1</strong>")
    .replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/gu, "$1<em>$2</em>")
    .replace(/\[([^\]\n]+)\]\(([^)\s]+)\)/gu, (all, label: string, target: string) =>
      SAFE_LINK.test(target) ? `<a href="${target}" rel="noopener noreferrer">${label}</a>` : all,
    )
    .replace(
      /\uE000(\d+)\uE000/gu,
      (_all, index: string) => `<code>${escapeHtml(codes[Number(index)] ?? "")}</code>`,
    );
}

const FENCE = /^ {0,3}(`{3,}|~{3,})\s*([\w+#.-]*)[^\n]*$/u;
const LIST = /^(\s*)(?:([-*+])|(\d+)[.)])\s+(.*)$/u;

export function codeBlock(code: string, language: string): string {
  const label = language === "" ? "" : `<div class="code-lang">${escapeHtml(language)}</div>`;
  return `<div class="code">${label}<pre><code>${highlight(code, language)}</code></pre></div>`;
}

/** Markdown to safe HTML: every character of the source is escaped; only http(s) and mailto links survive. */
export function markdownToHtml(source: string): string {
  const lines = source.replaceAll("\r\n", "\n").split("\n");
  const out: string[] = [];
  let paragraph: string[] = [];
  const flush = (): void => {
    if (paragraph.length > 0) out.push(`<p>${paragraph.map(inline).join("<br>")}</p>`);
    paragraph = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    const fence = FENCE.exec(line);
    if (fence !== null) {
      flush();
      const marker = fence[1] ?? "```";
      const body: string[] = [];
      for (i++; i < lines.length && !(lines[i] ?? "").trim().startsWith(marker); i++)
        body.push(lines[i] ?? "");
      out.push(codeBlock(body.join("\n"), fence[2] ?? ""));
      continue;
    }
    const heading = /^(#{1,6})\s+(.*?)\s*#*$/u.exec(line);
    if (heading !== null) {
      flush();
      const level = Math.min(6, (heading[1] ?? "#").length + 2);
      out.push(`<h${level}>${inline(heading[2] ?? "")}</h${level}>`);
    } else if (/^\s*([-*_])(\s*\1){2,}\s*$/u.test(line)) {
      flush();
      out.push("<hr>");
    } else if (line.startsWith(">")) {
      flush();
      const quoted: string[] = [];
      for (; i < lines.length && (lines[i] ?? "").startsWith(">"); i++)
        quoted.push((lines[i] ?? "").replace(/^>\s?/u, ""));
      i--;
      out.push(`<blockquote>${markdownToHtml(quoted.join("\n"))}</blockquote>`);
    } else if (LIST.test(line)) {
      flush();
      const ordered = LIST.exec(line)?.[3] !== undefined;
      const items: string[] = [];
      for (; i < lines.length; i++) {
        const entry = LIST.exec(lines[i] ?? "");
        if (entry === null || (entry[3] !== undefined) !== ordered) break;
        items.push(`<li>${inline(entry[4] ?? "")}</li>`);
      }
      i--;
      out.push(ordered ? `<ol>${items.join("")}</ol>` : `<ul>${items.join("")}</ul>`);
    } else if (line.trim() === "") flush();
    else paragraph.push(line);
  }
  flush();
  return out.join("\n");
}
