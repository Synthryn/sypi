import { Out, PANELS, joinLines, quote, type Segment } from "./markdown.ts";
import { list, record, text, type Json } from "./models.ts";

const unsupported = (type: string) => `[Unsupported Confluence node: ${type || "unknown"}]`;

function marked(node: Json, body: string): string {
  const core = body.trim();
  if (core === "") return body;
  let out = core;
  let href = "";
  for (const raw of list(node["marks"])) {
    const mark = record(raw);
    switch (text(mark["type"])) {
      case "code":
        out = `\`${out}\``;
        break;
      case "strong":
        out = `**${out}**`;
        break;
      case "em":
        out = `*${out}*`;
        break;
      case "strike":
        out = `~~${out}~~`;
        break;
      case "link":
        href = text(record(mark["attrs"])["href"]);
        break;
    }
  }
  if (href) out = `[${out}](${href})`;
  return `${/^\s*/u.exec(body)?.[0]}${out}${/\s*$/u.exec(body)?.[0]}`;
}

/** Inline nodes of a paragraph or heading as Markdown. */
function inline(nodes: unknown): string {
  return list(nodes)
    .map((raw) => {
      const node = record(raw);
      const attrs = record(node["attrs"]);
      switch (text(node["type"])) {
        case "text":
          return marked(node, text(node["text"]));
        case "hardBreak":
          return "\n";
        case "mention":
          return text(attrs["text"]) || "@user";
        case "emoji":
          return text(attrs["text"]) || text(attrs["shortName"]);
        case "status":
          return `[${text(attrs["text"]) || "status"}]`;
        case "date": {
          const ms = Number(attrs["timestamp"]);
          return Number.isFinite(ms) ? new Date(ms).toISOString().slice(0, 10) : "";
        }
        case "inlineCard": {
          const url = text(attrs["url"]);
          return url ? `[${url}](${url})` : unsupported("inlineCard");
        }
        default:
          return unsupported(text(node["type"]));
      }
    })
    .join("");
}

function items(node: Json, depth: number, ordered: boolean): string[] {
  const lines: string[] = [];
  const pad = "  ".repeat(depth);
  let number =
    Number(record(node["attrs"])["order"]) > 0 ? Number(record(node["attrs"])["order"]) - 1 : 0;
  for (const raw of list(node["content"])) {
    const entry = record(raw);
    const task = text(entry["type"]) === "taskItem";
    const sub = new Out();
    const nested: Json[] = [];
    for (const child of list(entry["content"]).map(record))
      if (["bulletList", "orderedList", "taskList"].includes(text(child["type"])))
        nested.push(child);
      else if (text(child["type"]) === "paragraph" || !task) block(child, sub);
    // A task item holds its words directly.
    const head = task ? inline(entry["content"]) : joinLines(sub.markdown());
    number++;
    const mark = task
      ? `- [${text(record(entry["attrs"])["state"]) === "DONE" ? "x" : " "}]`
      : ordered
        ? `${number}.`
        : "-";
    lines.push(`${pad}${mark} ${joinLines(head)}`);
    for (const deeper of nested)
      lines.push(...items(deeper, depth + 1, text(deeper["type"]) === "orderedList"));
  }
  return lines;
}

function table(node: Json): Segment | undefined {
  const rows = list(node["content"]).map((row) =>
    list(record(row)["content"]).map((raw) => {
      const cell = record(raw);
      const sub = new Out();
      for (const child of list(cell["content"])) block(record(child), sub);
      return { head: text(cell["type"]) === "tableHeader", text: joinLines(sub.markdown()) };
    }),
  );
  if (rows.length === 0) return undefined;
  const width = Math.max(...rows.map((row) => row.length));
  const grid = rows.map((row) => [
    ...row.map((c) => c.text),
    ...Array<string>(width - row.length).fill(""),
  ]);
  const header = rows[0]?.length !== 0 && rows[0]?.every((c) => c.head) === true;
  const first = header ? (grid.shift() ?? []) : [];
  return {
    kind: "table",
    header,
    columns: header ? first : Array<string>(width).fill(""),
    rows: grid,
  };
}

function block(node: Json, out: Out) {
  const type = text(node["type"]);
  const attrs = record(node["attrs"]);
  const children = () => {
    const sub = new Out();
    for (const child of list(node["content"])) block(record(child), sub);
    return sub;
  };
  switch (type) {
    case "paragraph":
      out.text(inline(node["content"]).trim());
      break;
    case "heading":
      out.text(
        `${"#".repeat(Math.min(6, Math.max(1, Number(attrs["level"]) || 1)))} ${joinLines(inline(node["content"]))}`,
      );
      break;
    case "bulletList":
    case "orderedList":
    case "taskList":
      out.text(items(node, 0, type === "orderedList").join("\n"));
      break;
    case "codeBlock":
      out.apart({
        kind: "code",
        language: text(attrs["language"]),
        text: list(node["content"])
          .map((part) => text(record(part)["text"]))
          .join(""),
      });
      break;
    case "blockquote":
      out.text(quote(children().markdown()));
      break;
    case "rule":
      out.text("---");
      break;
    case "panel": {
      const kind = text(attrs["panelType"]) || "panel";
      out.text(quote(`**${PANELS[kind] ?? "Panel"}**\n\n${children().markdown()}`));
      break;
    }
    case "expand":
    case "nestedExpand":
      out.text(`**${text(attrs["title"]).trim() || "Details"}**`);
      out.segments.push(...children().segments);
      break;
    case "table": {
      const made = table(node);
      if (made) out.apart(made);
      break;
    }
    case "layoutSection":
    case "layoutColumn":
    case "mediaGroup":
      out.segments.push(...children().segments);
      break;
    case "mediaSingle":
    case "media": {
      const media = type === "media" ? node : record(list(node["content"])[0]);
      const a = record(media["attrs"]);
      const name = text(a["alt"]) || text(a["id"]) || "media";
      out.text(`![${name}](${text(a["url"]) || `attachment:${name}`})`);
      break;
    }
    case "extension":
    case "bodiedExtension":
    case "inlineExtension":
      out.text(`[Unsupported Confluence macro: ${text(attrs["extensionKey"]) || "unknown"}]`);
      if (type === "bodiedExtension") out.segments.push(...children().segments);
      break;
    default:
      out.text(unsupported(type));
  }
}

/** A page body in Atlassian document format (the JSON text) as segments. */
export function fromAdf(source: string): Segment[] {
  let doc: unknown;
  try {
    doc = JSON.parse(source);
  } catch {
    return [{ kind: "text", text: "[The page body could not be read: invalid document.]" }];
  }
  const out = new Out();
  for (const child of list(record(doc)["content"])) block(record(child), out);
  return out.segments;
}
