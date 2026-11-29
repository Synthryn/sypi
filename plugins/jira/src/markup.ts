/**
 * Jira text, both ways. Cloud (REST v3) speaks the Atlassian document format (JSON); Data Center
 * (REST v2) speaks wiki markup. Reading turns either into markdown; writing sends markdown's plain
 * paragraphs, headings, bullet lists and code blocks as a document (Cloud) or as it is (Data Center).
 */
import { list, record, text } from "./models.ts";

type Json = Record<string, unknown>;

function marked(value: string, marks: unknown): string {
  let out = value;
  for (const entry of list(marks)) {
    const mark = record(entry);
    const type = text(mark["type"]);
    if (type === "code") out = `\`${out}\``;
    else if (type === "strong") out = `**${out}**`;
    else if (type === "em") out = `*${out}*`;
    else if (type === "strike") out = `~~${out}~~`;
    else if (type === "link") out = `[${out}](${text(record(mark["attrs"])["href"])})`;
  }
  return out;
}

function inline(node: Json): string {
  const attrs = record(node["attrs"]);
  switch (text(node["type"])) {
    case "text":
      return marked(text(node["text"]), node["marks"]);
    case "hardBreak":
      return "\n";
    case "mention":
      return text(attrs["text"]) || "@someone";
    case "emoji":
      return text(attrs["text"]) || text(attrs["shortName"]);
    case "status":
      return `[${text(attrs["text"])}]`;
    case "inlineCard":
      return text(attrs["url"]);
    case "date":
      return text(attrs["timestamp"]);
    default:
      return children(node, "");
  }
}
const children = (node: Json, joiner: string): string =>
  list(node["content"])
    .map((entry) => block(record(entry), ""))
    .join(joiner);

function items(node: Json, indent: string, ordered: boolean): string {
  return list(node["content"])
    .map((entry, at) => {
      const item = record(entry);
      const [head = "", ...rest] = list(item["content"]).map((child) =>
        block(record(child), `${indent}  `),
      );
      const mark = ordered ? `${at + 1}.` : "-";
      return `${indent}${mark} ${head.trimStart()}${rest.length > 0 ? `\n${rest.join("\n")}` : ""}`;
    })
    .join("\n");
}

function block(node: Json, indent: string): string {
  const attrs = record(node["attrs"]);
  switch (text(node["type"])) {
    case "paragraph":
      return list(node["content"])
        .map((entry) => inline(record(entry)))
        .join("");
    case "heading": {
      const level = Math.min(Math.max(Number(attrs["level"]) || 1, 1), 6);
      return `${"#".repeat(level)} ${children(node, "")}`;
    }
    case "bulletList":
      return items(node, indent, false);
    case "orderedList":
      return items(node, indent, true);
    case "codeBlock":
      return `\`\`\`${text(attrs["language"])}\n${children(node, "")}\n\`\`\``;
    case "blockquote":
      return children(node, "\n\n")
        .split("\n")
        .map((line) => `> ${line}`)
        .join("\n");
    case "rule":
      return "---";
    case "table":
      return list(node["content"])
        .map((row, at) => {
          const cells = list(record(row)["content"]).map((cell) =>
            children(record(cell), " ").replaceAll("\n", " ").replaceAll("|", "\\|"),
          );
          const line = `| ${cells.join(" | ")} |`;
          return at === 0 ? `${line}\n|${cells.map(() => " --- |").join("")}` : line;
        })
        .join("\n");
    case "panel":
    case "expand":
    case "listItem":
      return children(node, "\n\n");
    case "mediaSingle":
    case "mediaGroup":
    case "media":
      return "[attachment]";
    default:
      return inline(node);
  }
}

/** Markdown from a Cloud description or comment body (an Atlassian document). */
export function adfToMarkdown(value: unknown): string {
  const root = record(value);
  return children(root, "\n\n")
    .replaceAll(/\n{3,}/gu, "\n\n")
    .trim();
}

/** Markdown from Data Center wiki markup: headings, emphasis, code, links, lists. */
export function wikiToMarkdown(value: string): string {
  const fences: string[] = [];
  let out = value
    .replaceAll(/\{code(?::[^}]*)?\}([\s\S]*?)\{code\}/gu, (_all, body: string) => {
      fences.push(`\`\`\`\n${body.trim()}\n\`\`\``);
      return `\uE000${fences.length - 1}\uE000`;
    })
    .replaceAll(/\{noformat\}([\s\S]*?)\{noformat\}/gu, (_all, body: string) => {
      fences.push(`\`\`\`\n${body.trim()}\n\`\`\``);
      return `\uE000${fences.length - 1}\uE000`;
    });
  out = out
    .replaceAll(/\r\n?/gu, "\n")
    .replaceAll(/^(#+)\s+/gmu, (_all, marks: string) => `${"  ".repeat(marks.length - 1)}1. `)
    .replaceAll(/^h([1-6])\.\s+/gmu, (_all, level: string) => `${"#".repeat(Number(level))} `)
    .replaceAll(/\{\{([^}]+)\}\}/gu, "`$1`")
    .replaceAll(/(^|[\s(])\*([^\s*][^*\n]*?)\*(?=[\s).,;:!?]|$)/gmu, "$1**$2**")
    .replaceAll(/(^|[\s(])-([^\s-][^-\n]*?)-(?=[\s).,;:!?]|$)/gmu, "$1~~$2~~")
    .replaceAll(/\[([^\]|\n]+)\|(https?:[^\]\s]+)[^\]]*\]/gu, "[$1]($2)")
    .replaceAll(/^(\*+)\s+/gmu, (_all, stars: string) => `${"  ".repeat(stars.length - 1)}- `)
    .replaceAll(/^\|\|(.+)\|\|\s*$/gmu, (_all, row: string) => {
      const cells = row.split("||");
      return `| ${cells.join(" | ")} |\n|${cells.map(() => " --- |").join("")}`;
    });
  return out
    .replaceAll(/\uE000(\d+)\uE000/gu, (_all, at: string) => fences[Number(at)] ?? "")
    .trim();
}

/** Markdown from whatever the flavor sent for a description or comment body. */
export function toMarkdown(value: unknown): string {
  if (typeof value === "string") return wikiToMarkdown(value);
  return adfToMarkdown(value);
}

const mark = (type: string, attrs?: Json) => ({ type, ...(attrs ? { attrs } : {}) });
/** `**bold**`, `*italic*` and `` `code` `` of one line as document text nodes. */
function inlineNodes(line: string): Json[] {
  const out: Json[] = [];
  const pattern = /\*\*([^*]+)\*\*|`([^`]+)`|\[([^\]]+)\]\((https?:[^)\s]+)\)/gu;
  let last = 0;
  for (const match of line.matchAll(pattern)) {
    if (match.index > last) out.push({ type: "text", text: line.slice(last, match.index) });
    if (match[1] !== undefined) out.push({ type: "text", text: match[1], marks: [mark("strong")] });
    else if (match[2] !== undefined)
      out.push({ type: "text", text: match[2], marks: [mark("code")] });
    else
      out.push({
        type: "text",
        text: match[3] ?? "",
        marks: [mark("link", { href: match[4] ?? "" })],
      });
    last = match.index + match[0].length;
  }
  if (last < line.length) out.push({ type: "text", text: line.slice(last) });
  return out;
}
const paragraph = (lines: string[]): Json => ({
  type: "paragraph",
  content: lines.flatMap((line, at) => [
    ...(at > 0 ? [{ type: "hardBreak" }] : []),
    ...inlineNodes(line),
  ]),
});

/** An Atlassian document for markdown text: paragraphs, headings, bullet and numbered lists, code blocks. */
export function markdownToAdf(source: string): Json {
  const content: Json[] = [];
  const lines = source.replaceAll(/\r\n?/gu, "\n").split("\n");
  let at = 0;
  while (at < lines.length) {
    const line = lines[at] ?? "";
    const fence = /^```\s*(\S*)\s*$/u.exec(line);
    const heading = /^(#{1,6})\s+(.*\S)\s*$/u.exec(line);
    const bullet = /^\s*[-*]\s+/u.test(line);
    const numbered = /^\s*\d+\.\s+/u.test(line);
    if (line.trim() === "") at++;
    else if (fence) {
      const body: string[] = [];
      for (at++; at < lines.length && !/^```\s*$/u.test(lines[at] ?? ""); at++)
        body.push(lines[at] ?? "");
      at++;
      content.push({
        type: "codeBlock",
        ...(fence[1] ? { attrs: { language: fence[1] } } : {}),
        content: body.length > 0 ? [{ type: "text", text: body.join("\n") }] : [],
      });
    } else if (heading) {
      content.push({
        type: "heading",
        attrs: { level: heading[1]?.length ?? 1 },
        content: inlineNodes(heading[2] ?? ""),
      });
      at++;
    } else if (bullet || numbered) {
      const pattern = bullet ? /^\s*[-*]\s+(.*)$/u : /^\s*\d+\.\s+(.*)$/u;
      const entries: Json[] = [];
      for (
        let match = pattern.exec(lines[at] ?? "");
        match;
        match = pattern.exec(lines[at] ?? "")
      ) {
        entries.push({ type: "listItem", content: [paragraph([match[1] ?? ""])] });
        at++;
      }
      content.push({ type: bullet ? "bulletList" : "orderedList", content: entries });
    } else {
      const run: string[] = [];
      for (
        ;
        at < lines.length &&
        (lines[at] ?? "").trim() !== "" &&
        !/^(```|#{1,6}\s|\s*[-*]\s|\s*\d+\.\s)/u.test(lines[at] ?? "");
        at++
      )
        run.push(lines[at] ?? "");
      if (run.length === 0) {
        run.push(lines[at] ?? "");
        at++;
      }
      content.push(paragraph(run));
    }
  }
  if (content.length === 0) content.push({ type: "paragraph", content: [] });
  return { type: "doc", version: 1, content };
}
