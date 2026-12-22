import type { Block } from "./api.ts";
import { linkOf, list, record, text } from "./models.ts";

export type Segment =
  | { kind: "text"; text: string }
  | { kind: "code"; language: string; text: string }
  | { kind: "table"; header: boolean; columns: string[]; rows: string[][] };

export function inline(rich: unknown): string {
  return list(rich)
    .map((entry) => {
      const item = record(entry);
      const base = text(item["plain_text"]);
      if (base === "") return "";
      if (item["type"] === "equation") return `$${base}$`;
      const marks = record(item["annotations"]);
      const href = text(item["href"]);
      const lead = /^\s*/u.exec(base)?.[0] ?? "";
      const trail = base.trim() === "" ? "" : (/\s*$/u.exec(base)?.[0] ?? "");
      let core = base.trim();
      if (core === "") return base;
      if (marks["code"] === true) core = `\`${core}\``;
      if (marks["bold"] === true) core = `**${core}**`;
      if (marks["italic"] === true) core = `*${core}*`;
      if (marks["strikethrough"] === true) core = `~~${core}~~`;
      if (href) core = `[${core}](${href})`;
      return `${lead}${core}${trail}`;
    })
    .join("");
}

const urlOf = (value: unknown): string => {
  const holder = record(value);
  const kind = text(holder["type"]);
  return text(record(holder[kind])["url"]) || text(holder["url"]);
};
const indented = (value: string, pad: string): string =>
  value
    .split("\n")
    .map((line) => (line === "" ? line : `${pad}${line}`))
    .join("\n");

export function render(blocks: readonly Block[]): Segment[] {
  const out: Segment[] = [];
  let tight = false;
  const push = (made: string, inList: boolean, prefix: string) => {
    if (made === "") return;
    const body = indented(made, prefix);
    const last = out.at(-1);
    if (last?.kind === "text") last.text += `${tight && inList ? "\n" : "\n\n"}${body}`;
    else out.push({ kind: "text", text: body });
    tight = inList;
  };
  const apart = (segment: Segment) => {
    out.push(segment);
    tight = false;
  };

  const walk = (siblings: readonly Block[], depth: number, prefix = "") => {
    let number = 0;
    for (const block of siblings) {
      const type = text(block["type"]);
      const data = record(block[type]);
      number = type === "numbered_list_item" ? number + 1 : 0;
      const rich = inline(data["rich_text"]);
      const nested = (deeper: number, quoted = prefix) =>
        walk(block.children ?? [], deeper, quoted);
      const pad = "  ".repeat(depth);
      switch (type) {
        case "paragraph":
          push(rich && indented(rich, pad), false, prefix);
          nested(depth);
          break;
        case "heading_1":
        case "heading_2":
        case "heading_3":
          push(`${"#".repeat(Number(type.slice(-1)))} ${rich}`, false, prefix);
          nested(depth);
          break;
        case "bulleted_list_item":
        case "numbered_list_item":
        case "to_do":
        case "toggle": {
          const mark =
            type === "numbered_list_item"
              ? `${number}.`
              : type === "to_do"
                ? `- [${data["checked"] === true ? "x" : " "}]`
                : "-";
          push(`${pad}${mark} ${rich}`, true, prefix);
          nested(depth + 1);
          break;
        }
        case "quote":
        case "callout": {
          const icon = text(record(data["icon"])["emoji"]);
          const lead = type === "callout" && icon ? `${icon} ` : "";
          push(indented(`${lead}${rich}`, `${pad}> `), false, prefix);
          nested(depth, `${prefix}> `);
          break;
        }
        case "code":
          apart({
            kind: "code",
            language: text(data["language"]) === "plain text" ? "" : text(data["language"]),
            text: list(data["rich_text"])
              .map((item) => text(record(item)["plain_text"]))
              .join(""),
          });
          break;
        case "divider":
          push("---", false, prefix);
          break;
        case "equation":
          push(`$$\n${text(data["expression"])}\n$$`, false, prefix);
          break;
        case "table": {
          const rows = (block.children ?? []).map((row) =>
            list(record(record(row)["table_row"])["cells"]).map((cell) => inline(cell)),
          );
          const header = data["has_column_header"] === true;
          const width = Math.max(
            Number(data["table_width"] ?? 0),
            ...rows.map((row) => row.length),
          );
          const padded = rows.map((row) => [...row, ...Array(width - row.length).fill("")]);
          const first = header ? (padded.shift() ?? []) : [];
          apart({
            kind: "table",
            header,
            columns: header ? first : Array.from({ length: width }, () => ""),
            rows: padded,
          });
          break;
        }
        case "child_page":
        case "child_database": {
          const title = text(data["title"]) || "Untitled";
          push(
            `[${type === "child_page" ? "Page" : "Database"}: ${title}](${linkOf(text(block["id"]))})`,
            false,
            prefix,
          );
          break;
        }
        case "link_to_page": {
          const id = text(data["page_id"]) || text(data["database_id"]);
          if (id) push(`[Linked page](${linkOf(id)})`, false, prefix);
          break;
        }
        case "bookmark":
        case "embed":
        case "link_preview": {
          const url = text(data["url"]);
          const caption = inline(data["caption"]);
          if (url) push(`[${caption || url}](${url})`, false, prefix);
          break;
        }
        case "image":
        case "video":
        case "file":
        case "pdf":
        case "audio": {
          const url = urlOf(data);
          const caption = inline(data["caption"]) || text(data["name"]) || type;
          if (url)
            push(
              type === "image" ? `![${caption}](${url})` : `[${caption}](${url})`,
              false,
              prefix,
            );
          break;
        }
        case "column_list":
        case "column":
        case "synced_block":
          nested(depth);
          break;
        case "table_of_contents":
        case "breadcrumb":
        case "table_row":
          break;
        default:
          push(`[Unsupported Notion block: ${type || "unknown"}]`, false, prefix);
      }
    }
  };
  walk(blocks, 0);
  return out;
}

const cell = (value: string) => value.replaceAll("|", "\\|").replaceAll("\n", " ");
export function toMarkdown(segments: readonly Segment[]): string {
  return segments
    .map((segment) => {
      if (segment.kind === "text") return segment.text;
      if (segment.kind === "code") return `\`\`\`${segment.language}\n${segment.text}\n\`\`\``;
      const line = (row: readonly string[]) => `| ${row.map(cell).join(" | ")} |`;
      return [
        line(segment.columns),
        line(segment.columns.map(() => "---")),
        ...segment.rows.map(line),
      ].join("\n");
    })
    .join("\n\n");
}

/** `value` in chunks of at most `size` characters, broken between lines where one fits. */
export function pieces(value: string, size: number): string[] {
  const out: string[] = [];
  let current = "";
  const flush = () => {
    if (current !== "") out.push(current);
    current = "";
  };
  for (const line of value.split("\n")) {
    if (current.length + line.length + 1 > size) flush();
    for (let rest = line; ; rest = rest.slice(size)) {
      if (rest.length <= size) {
        current = current === "" ? rest : `${current}\n${rest}`;
        break;
      }
      flush();
      out.push(rest.slice(0, size));
    }
  }
  flush();
  return out;
}
