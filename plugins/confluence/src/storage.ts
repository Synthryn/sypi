import { Out, PANELS, joinLines, placeholder, quote, type Segment } from "./markdown.ts";
import { isEl, kids, param, parse, textOf, type El, type Node } from "./xml.ts";

const HEADING = /^h([1-6])$/u;
const LISTS = ["ul", "ol", "ac:task-list"];
const BLOCKS = [
  "p", "ul", "ol", "table", "pre", "blockquote", "hr", "div", "ac:task-list", "ac:layout",
  "ac:layout-section", "ac:layout-cell", "ac:rich-text-body", "section", "article", "details",
  "li", "tr", "td", "th", "tbody", "thead",
]; // prettier-ignore
const INLINE_MACROS = ["status", "jira", "anchor", "emoji"];

const squash = (value: string) => value.replaceAll(/\s+/gu, " ");

/** Inline content as Markdown: marks, links, mentions, emoticons and inline macros. */
function inline(nodes: readonly Node[]): string {
  let out = "";
  for (const node of nodes) {
    if (!isEl(node)) {
      out += squash(node);
      continue;
    }
    const inner = () => inline(node.children);
    // Marks wrap the words, not the spaces around them.
    const mark = (open: string, close = open) => {
      const body = inner();
      const core = body.trim();
      return core === ""
        ? body
        : `${/^\s*/u.exec(body)?.[0]}${open}${core}${close}${/\s*$/u.exec(body)?.[0]}`;
    };
    switch (node.name) {
      case "strong":
      case "b":
        out += mark("**");
        break;
      case "em":
      case "i":
        out += mark("*");
        break;
      case "s":
      case "del":
      case "strike":
        out += mark("~~");
        break;
      case "code":
        out += mark("`");
        break;
      case "a": {
        const label = inner().trim();
        const href = node.attrs["href"] ?? "";
        out += href === "" ? label : `[${label || href}](${href})`;
        break;
      }
      case "br":
        out += "\n";
        break;
      case "img":
        out += `![${node.attrs["alt"] ?? ""}](${node.attrs["src"] ?? ""})`;
        break;
      case "time":
        out += node.attrs["datetime"] ?? textOf(node);
        break;
      case "ac:link": {
        const page = kids(node, "ri:page")[0];
        const user = kids(node, "ri:user")[0];
        const file = kids(node, "ri:attachment")[0];
        const body = kids(node, "ac:link-body")[0];
        const label = (
          body ? inline(body.children) : textOf(kids(node, "ac:plain-text-link-body")[0] ?? "")
        ).trim();
        if (user) out += `@${label || "user"}`;
        else if (file)
          out += `[${label || (file.attrs["ri:filename"] ?? "file")}](attachment:${file.attrs["ri:filename"] ?? ""})`;
        else if (page) {
          const title = page.attrs["ri:content-title"] ?? "";
          const space = page.attrs["ri:space-key"];
          out += `[${label || title}](page:${space ? `${space}/` : ""}${title})`;
        } else out += label || (node.attrs["ac:anchor"] ? `[#${node.attrs["ac:anchor"]}]` : "");
        break;
      }
      case "ac:image": {
        const file = kids(node, "ri:attachment")[0];
        const url = kids(node, "ri:url")[0];
        const name = file?.attrs["ri:filename"];
        const alt = node.attrs["ac:alt"] ?? name ?? "";
        out += `![${alt}](${url ? (url.attrs["ri:value"] ?? "") : `attachment:${name ?? ""}`})`;
        break;
      }
      case "ac:emoticon":
        out += node.attrs["ac:emoji-fallback"] ?? `:${node.attrs["ac:name"] ?? "emoticon"}:`;
        break;
      case "ac:structured-macro":
      case "ac:macro": {
        const name = node.attrs["ac:name"] ?? "";
        if (name === "status") out += `[${param(node, "title") || "status"}]`;
        else if (name === "jira") out += `[Jira: ${param(node, "key") || "issue"}]`;
        else if (name === "anchor") break;
        else out += placeholder(name);
        break;
      }
      case "ac:placeholder":
        break;
      default:
        // Spans, underline, inline comment markers, unknown inline elements: their words are kept.
        out += inner();
    }
  }
  return out;
}

/** Text of a list item without its nested lists; `nested` are those lists. */
function item(el: El): { head: string; nested: El[] } {
  const nested = el.children.filter(
    (child): child is El => isEl(child) && LISTS.includes(child.name),
  );
  const rest = el.children.filter((child) => !nested.includes(child as El));
  const out = new Out();
  blocks(rest, out);
  return { head: joinLines(out.markdown()), nested };
}

function list(el: El, depth: number): string[] {
  const lines: string[] = [];
  const pad = "  ".repeat(depth);
  let number = 0;
  if (el.name === "ac:task-list") {
    for (const task of kids(el, "ac:task")) {
      const done = textOf(kids(task, "ac:task-status")[0] ?? "").trim() === "complete";
      const body = kids(task, "ac:task-body")[0];
      lines.push(`${pad}- [${done ? "x" : " "}] ${joinLines(inline(body?.children ?? []))}`);
    }
    return lines;
  }
  for (const li of kids(el, "li")) {
    const { head, nested } = item(li);
    number++;
    lines.push(`${pad}${el.name === "ol" ? `${number}.` : "-"} ${head}`);
    for (const deeper of nested) lines.push(...list(deeper, depth + 1));
  }
  return lines;
}

function table(el: El): Segment | undefined {
  const rows = [
    ...el.children,
    ...el.children.flatMap((child) => (isEl(child) ? kids(child, "tr") : [])),
  ].filter((child): child is El => isEl(child) && child.name === "tr");
  if (rows.length === 0) return undefined;
  const cells = rows.map((row) =>
    row.children
      .filter((child): child is El => isEl(child) && (child.name === "td" || child.name === "th"))
      .map((c) => {
        const out = new Out();
        blocks(c.children, out);
        return { head: c.name === "th", text: joinLines(out.markdown()) };
      }),
  );
  const width = Math.max(...cells.map((row) => row.length));
  const grid = cells.map((row) => [
    ...row.map((c) => c.text),
    ...Array<string>(width - row.length).fill(""),
  ]);
  const header = cells[0]?.length !== 0 && cells[0]?.every((c) => c.head) === true;
  const first = header ? (grid.shift() ?? []) : [];
  return {
    kind: "table",
    header,
    columns: header ? first : Array<string>(width).fill(""),
    rows: grid,
  };
}

function macro(el: El, out: Out) {
  const name = el.attrs["ac:name"] ?? "";
  const body = kids(el, "ac:rich-text-body")[0];
  const inner = () => {
    const sub = new Out();
    blocks(body?.children ?? [], sub);
    return sub;
  };
  if (name in PANELS) {
    const title = param(el, "title");
    const label = `**${PANELS[name]}${title ? ` — ${title.trim()}` : ""}**`;
    out.text(quote(`${label}\n\n${inner().markdown()}`.trim()));
  } else if (name === "code" || name === "noformat") {
    const language = param(el, "language");
    out.apart({
      kind: "code",
      language: name === "noformat" ? "" : language,
      text: textOf(kids(el, "ac:plain-text-body")[0] ?? "").replace(/\n$/u, ""),
    });
  } else if (name === "expand" || name === "ui-expand") {
    out.text(`**${param(el, "title").trim() || "Details"}**`);
    for (const segment of inner().segments) out.segments.push(segment);
  } else if (["section", "column", "excerpt", "div", "details", "panel-body"].includes(name))
    for (const segment of inner().segments) out.segments.push(segment);
  else if (INLINE_MACROS.includes(name)) out.text(inline([el]));
  else {
    out.text(placeholder(name));
    if (body) for (const segment of inner().segments) out.segments.push(segment);
  }
}

/** Block nodes into `out`; runs of inline nodes between them become paragraphs. */
function blocks(nodes: readonly Node[], out: Out) {
  let run: Node[] = [];
  const flush = () => {
    const text = inline(run).trim();
    run = [];
    if (text !== "") out.text(text);
  };
  for (const node of nodes) {
    const block =
      isEl(node) &&
      (BLOCKS.includes(node.name) ||
        HEADING.test(node.name) ||
        (node.name === "ac:structured-macro" &&
          !INLINE_MACROS.includes(node.attrs["ac:name"] ?? "")));
    if (!isEl(node) || !block) {
      run.push(node);
      continue;
    }
    flush();
    const level = HEADING.exec(node.name)?.[1];
    if (level) out.text(`${"#".repeat(Number(level))} ${joinLines(inline(node.children))}`);
    else if (node.name === "p") out.text(inline(node.children).trim());
    else if (LISTS.includes(node.name)) out.text(list(node, 0).join("\n"));
    else if (node.name === "table") {
      const made = table(node);
      if (made) out.apart(made);
    } else if (node.name === "pre")
      out.apart({ kind: "code", language: "", text: textOf(node).replace(/\n$/u, "") });
    else if (node.name === "blockquote") {
      const sub = new Out();
      blocks(node.children, sub);
      out.text(quote(sub.markdown()));
    } else if (node.name === "hr") out.text("---");
    else if (node.name === "ac:structured-macro") macro(node, out);
    else blocks(node.children, out);
  }
  flush();
}

/** A page body in storage format as segments (and so Markdown). */
export function fromStorage(source: string): Segment[] {
  const out = new Out();
  blocks(parse(source), out);
  return out.segments;
}
