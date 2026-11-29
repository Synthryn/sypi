import { NotionError } from "./api.ts";
import { record, text, type Json } from "./models.ts";

/** A text run longer than this is split: one request body may hold 16 KiB. */
const PIECE = 6000;
/** Notion refuses a rich-text run above 2000 characters. */
const RUN = 2000;
/** Bytes of blocks one request carries; the host caps a body at 16 KiB, and the page or parent travels with it. */
const BATCH_BYTES = 13000;
/** Blocks (nested ones included) one request carries. */
const BATCH_BLOCKS = 100;
/** Notion accepts two levels of nesting in one request. */
const MAX_NEST = 2;

const LANGUAGES = new Set(
  "abap abc agda arduino assembly bash basic bnf c c# c++ clojure coffeescript coq css dart dhall diff docker ebnf elixir elm erlang f# flow fortran gherkin glsl go graphql groovy haskell hcl html idris java javascript json julia kotlin latex less lisp livescript lua makefile markdown markup matlab mermaid nix objective-c ocaml pascal perl php powershell prolog protobuf purescript python r racket reason ruby rust sass scala scheme scss shell smalltalk solidity sql swift toml typescript verilog vhdl xml yaml".split(
    " ",
  ),
);
const ALIASES: Readonly<Record<string, string>> = {
  js: "javascript",
  jsx: "javascript",
  mjs: "javascript",
  ts: "typescript",
  tsx: "typescript",
  sh: "shell",
  zsh: "shell",
  py: "python",
  yml: "yaml",
  rs: "rust",
  rb: "ruby",
  md: "markdown",
  cpp: "c++",
  cs: "c#",
  csharp: "c#",
  dockerfile: "docker",
  objc: "objective-c",
  golang: "go",
  kt: "kotlin",
  tex: "latex",
  jsonc: "json",
  text: "plain text",
  txt: "plain text",
};
const language = (given: string): string => {
  const name = given.trim().toLowerCase();
  const found = ALIASES[name] ?? name;
  return LANGUAGES.has(found) ? found : "plain text";
};

interface Marks {
  bold?: true;
  italic?: true;
  strikethrough?: true;
  code?: true;
}
function runs(content: string, marks: Marks, link: string | undefined): Json[] {
  const out: Json[] = [];
  for (let at = 0; at < content.length; at += RUN) {
    out.push({
      type: "text",
      text: { content: content.slice(at, at + RUN), ...(link ? { link: { url: link } } : {}) },
      ...(Object.keys(marks).length > 0 ? { annotations: { ...marks } } : {}),
    });
  }
  return out;
}
const INLINE =
  /`([^`\n]+)`|\*\*(.+?)\*\*|~~(.+?)~~|\[([^\]\n]+)\]\((https?:\/\/[^\s)]+|mailto:[^\s)]+)\)|\*([^*\n]+)\*/gsu;
/** Inline Markdown (code, bold, italic, strike, links) as Notion rich text. */
export function richText(source: string, marks: Marks = {}, link?: string): Json[] {
  const out: Json[] = [];
  let at = 0;
  for (const found of source.matchAll(INLINE)) {
    out.push(...runs(source.slice(at, found.index), marks, link));
    const [whole, code, bold, strike, label, href, italic] = found;
    if (code !== undefined) out.push(...runs(code, { ...marks, code: true }, link));
    else if (bold !== undefined) out.push(...richText(bold, { ...marks, bold: true }, link));
    else if (strike !== undefined)
      out.push(...richText(strike, { ...marks, strikethrough: true }, link));
    else if (label !== undefined) out.push(...richText(label, marks, href));
    else if (italic !== undefined) out.push(...richText(italic, { ...marks, italic: true }, link));
    at = found.index + whole.length;
  }
  out.push(...runs(source.slice(at), marks, link));
  return out;
}

/** Splits text at line ends into pieces of at most `PIECE` characters. */
function pieces(value: string): string[] {
  const out: string[] = [];
  let current = "";
  for (const line of value.split("\n")) {
    if (current !== "" && current.length + line.length + 1 > PIECE) {
      out.push(current);
      current = "";
    }
    let rest = line;
    while (rest.length > PIECE) {
      if (current !== "") out.push(current);
      out.push(rest.slice(0, PIECE));
      current = "";
      rest = rest.slice(PIECE);
    }
    current = current === "" ? rest : `${current}\n${rest}`;
  }
  if (current !== "") out.push(current);
  return out;
}
const single = (line: string): string => {
  if (line.length > PIECE)
    throw new NotionError(`A heading or list line is longer than ${PIECE} characters; split it.`);
  return line;
};

const block = (type: string, body: Json): Json => ({ object: "block", type, [type]: body });
const paragraph = (value: string): Json[] =>
  pieces(value).map((piece) => block("paragraph", { rich_text: richText(piece) }));

const ITEM = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/u;
const FENCE = /^\s*(```|~~~)\s*(\S*)\s*$/u;
const HEADING = /^(#{1,6})\s+(.*?)\s*#*\s*$/u;
const RULE = /^\s*([-*_])(\s*\1){2,}\s*$/u;
const TABLE_SEPARATOR = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/u;
const IMAGE = /^\s*!\[([^\]]*)\]\((https?:\/\/[^\s)]+)\)\s*$/u;
const width = (indent: string) => indent.replaceAll("\t", "    ").length;
const cells = (row: string): string[] =>
  row
    .trim()
    .replace(/^\|/u, "")
    .replace(/\|$/u, "")
    .split(/(?<!\\)\|/u)
    .map((cell) => cell.trim().replaceAll("\\|", "|"));

/** Markdown as Notion blocks: headings, lists (nested, to-dos), quotes, code, dividers, tables, images, equations, paragraphs. */
export function toBlocks(markdown: string): Json[] {
  const lines = markdown.replaceAll("\r\n", "\n").split("\n");
  const out: Json[] = [];
  // The open list items, outermost first, with the indentation each started at.
  let stack: { indent: number; body: Json }[] = [];
  const special = (line: string) =>
    HEADING.test(line) ||
    FENCE.test(line) ||
    ITEM.test(line) ||
    line.startsWith(">") ||
    RULE.test(line) ||
    line.trim().startsWith("|") ||
    line.trim() === "$$" ||
    IMAGE.test(line);
  const place = (item: Json, parent: Json | undefined) => {
    if (!parent) out.push(item);
    else adopt(parent, item);
  };

  for (let at = 0; at < lines.length; at++) {
    const line = lines[at] ?? "";
    if (line.trim() === "") continue;
    const item = ITEM.exec(line);
    if (item) {
      const [, lead = "", mark = "", rest = ""] = item;
      const indent = width(lead);
      while (stack.length > 0 && (stack.at(-1)?.indent ?? 0) >= indent) stack.pop();
      const todo = /^\[([ xX])\]\s+(.*)$/u.exec(rest);
      const body = single(todo ? (todo[2] ?? "") : rest);
      const kind = todo ? "to_do" : /^\d/u.test(mark) ? "numbered_list_item" : "bulleted_list_item";
      const data: Json = {
        rich_text: richText(body),
        ...(todo ? { checked: todo[1] !== " " } : {}),
      };
      const made = block(kind, data);
      const parent = stack[Math.min(stack.length, MAX_NEST) - 1]?.body;
      place(made, parent);
      stack.push({ indent, body: made });
      continue;
    }
    // Text indented under a list item belongs to it.
    const under = stack.at(-1);
    if (under && width(/^\s*/u.exec(line)?.[0] ?? "") > under.indent && !special(line)) {
      for (const made of paragraph(line.trim())) adopt(under.body, made);
      continue;
    }
    stack = [];
    const fence = FENCE.exec(line);
    if (fence) {
      const body: string[] = [];
      for (
        at++;
        at < lines.length && !new RegExp(`^\\s*${fence[1]}\\s*$`, "u").test(lines[at] ?? "");
        at++
      )
        body.push(lines[at] ?? "");
      for (const piece of pieces(body.join("\n")))
        out.push(
          block("code", {
            rich_text: richText(piece, {}).map(plainRun),
            language: language(fence[2] ?? ""),
          }),
        );
      continue;
    }
    if (line.trim() === "$$") {
      const body: string[] = [];
      for (at++; at < lines.length && (lines[at] ?? "").trim() !== "$$"; at++)
        body.push(lines[at] ?? "");
      out.push(block("equation", { expression: body.join("\n").slice(0, PIECE) }));
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      const level = Math.min((heading[1] ?? "#").length, 3);
      out.push(block(`heading_${level}`, { rich_text: richText(single(heading[2] ?? "")) }));
      continue;
    }
    if (RULE.test(line)) {
      out.push(block("divider", {}));
      continue;
    }
    const picture = IMAGE.exec(line);
    if (picture) {
      out.push(
        block("image", {
          type: "external",
          external: { url: picture[2] ?? "" },
          ...(picture[1] ? { caption: richText(picture[1]) } : {}),
        }),
      );
      continue;
    }
    if (line.startsWith(">")) {
      const quoted: string[] = [];
      for (; at < lines.length && (lines[at] ?? "").startsWith(">"); at++)
        quoted.push((lines[at] ?? "").replace(/^>\s?/u, ""));
      at--;
      for (const piece of pieces(quoted.join("\n")))
        out.push(block("quote", { rich_text: richText(piece) }));
      continue;
    }
    if (line.trim().startsWith("|") && TABLE_SEPARATOR.test(lines[at + 1] ?? "")) {
      const rows = [cells(line)];
      for (at += 2; at < lines.length && (lines[at] ?? "").trim().startsWith("|"); at++)
        rows.push(cells(lines[at] ?? ""));
      at--;
      const columns = Math.max(...rows.map((row) => row.length));
      out.push(
        block("table", {
          table_width: columns,
          has_column_header: true,
          has_row_header: false,
          children: rows.map((row) =>
            block("table_row", {
              cells: Array.from({ length: columns }, (_, column) => richText(row[column] ?? "")),
            }),
          ),
        }),
      );
      continue;
    }
    const body = [line];
    while (
      at + 1 < lines.length &&
      (lines[at + 1] ?? "").trim() !== "" &&
      !special(lines[at + 1] ?? "")
    )
      body.push(lines[++at] ?? "");
    out.push(...paragraph(body.join("\n")));
  }
  return out;
}

/** Adds a child to a block; the children of a block live inside the object named by its type. */
function adopt(parent: Json, child: Json) {
  const body = record(parent[text(parent["type"])]);
  const kids = Array.isArray(body["children"]) ? body["children"] : (body["children"] = []);
  kids.push(child);
}

/** A code block holds its text as written: marks are not read inside it. */
const plainRun = (run: Json): Json => {
  const { annotations: _marks, ...rest } = run;
  return rest;
};
/** How many blocks a tree holds, itself included. */
export function blockCount(blocks: readonly Json[]): number {
  let count = 0;
  const walk = (list: readonly Json[]) => {
    for (const item of list) {
      count++;
      const kids = record(item[text(item["type"])])["children"];
      if (Array.isArray(kids)) walk(kids.map(record));
    }
  };
  walk(blocks);
  return count;
}

/** Blocks grouped into requests of at most 100 blocks and about 13 KB each. */
export function batches(blocks: readonly Json[]): Json[][] {
  const out: Json[][] = [];
  let current: Json[] = [];
  let bytes = 0;
  let count = 0;
  for (const item of blocks) {
    const size = Buffer.byteLength(JSON.stringify(item));
    const nested = blockCount([item]);
    if (size > BATCH_BYTES || nested > BATCH_BLOCKS)
      throw new NotionError("One block is too large to send in a request; split the text up.");
    if (current.length > 0 && (bytes + size > BATCH_BYTES || count + nested > BATCH_BLOCKS)) {
      out.push(current);
      current = [];
      bytes = 0;
      count = 0;
    }
    current.push(item);
    bytes += size;
    count += nested;
  }
  if (current.length > 0) out.push(current);
  return out;
}
