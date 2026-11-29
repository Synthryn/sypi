/** Markdown as Confluence storage format (XHTML with `ac:` macros): the other direction of `storage.ts`. */
const escape = (value: string): string =>
  value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const attr = (value: string): string => escape(value).replaceAll('"', "&quot;");
const cdata = (value: string): string =>
  `<![CDATA[${value.replaceAll("]]>", "]]]]><![CDATA[>")}]]>`;

/** The code macro's languages; others (and none) leave the macro unset. */
const LANGUAGES =
  "actionscript3 applescript bash c# cpp css coldfusion delphi diff erlang groovy html java javafx javascript perl php powershell python ruby scala sql vb xml yaml".split(
    " ",
  );
const ALIASES: Readonly<Record<string, string>> = {
  js: "javascript", jsx: "javascript", ts: "javascript", tsx: "javascript", typescript: "javascript",
  json: "javascript", sh: "bash", shell: "bash", zsh: "bash", py: "python", yml: "yaml", "c++": "cpp",
  cs: "c#", csharp: "c#", rb: "ruby", ps1: "powershell",
}; // prettier-ignore

const INLINE =
  /`([^`\n]+)`|\*\*(.+?)\*\*|~~(.+?)~~|!\[([^\]\n]*)\]\((https?:\/\/[^\s)]+)\)|\[([^\]\n]+)\]\((https?:\/\/[^\s)]+|mailto:[^\s)]+|page:[^)\n]+)\)|\*([^*\n]+)\*/gsu;

/** Inline Markdown (code, bold, italic, strike, links, images, `page:` links) as storage markup. */
export function inline(source: string): string {
  let out = "";
  let at = 0;
  for (const found of source.matchAll(INLINE)) {
    out += escape(source.slice(at, found.index)).replaceAll("\n", "<br />");
    const [whole, code, bold, strike, alt, image, label, href, italic] = found;
    if (code !== undefined) out += `<code>${escape(code)}</code>`;
    else if (bold !== undefined) out += `<strong>${inline(bold)}</strong>`;
    else if (strike !== undefined)
      out += `<span style="text-decoration: line-through;">${inline(strike)}</span>`;
    else if (image !== undefined)
      out += `<ac:image${alt ? ` ac:alt="${attr(alt)}"` : ""}><ri:url ri:value="${attr(image)}" /></ac:image>`;
    else if (label !== undefined && href !== undefined) {
      if (href.startsWith("page:")) {
        const [space, title] = /^page:(?:([^/]+)\/)?(.+)$/u.exec(href)?.slice(1) ?? [];
        out += `<ac:link><ri:page${space ? ` ri:space-key="${attr(space)}"` : ""} ri:content-title="${attr(title ?? "")}" /><ac:plain-text-link-body>${cdata(label)}</ac:plain-text-link-body></ac:link>`;
      } else out += `<a href="${attr(href)}">${inline(label)}</a>`;
    } else if (italic !== undefined) out += `<em>${inline(italic)}</em>`;
    at = found.index + whole.length;
  }
  return out + escape(source.slice(at)).replaceAll("\n", "<br />");
}

const ITEM = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/u;
const FENCE = /^\s*(```|~~~)\s*(\S*)\s*$/u;
const HEADING = /^(#{1,6})\s+(.*?)\s*#*\s*$/u;
const RULE = /^\s*([-*_])(\s*\1){2,}\s*$/u;
const SEPARATOR = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/u;
const width = (indent: string) => indent.replaceAll("\t", "    ").length;
const cells = (row: string): string[] =>
  row
    .trim()
    .replace(/^\|/u, "")
    .replace(/\|$/u, "")
    .split(/(?<!\\)\|/u)
    .map((cell) => cell.trim().replaceAll("\\|", "|"));

interface Entry {
  indent: number;
  ordered: boolean;
  todo: boolean | undefined;
  body: string;
  kids: Entry[];
}
/** FNV-1a: task ids that depend on the words, so the same draft always makes the same markup. */
const taskId = (value: string): number => {
  let hash = 2166136261;
  for (const char of value) hash = Math.imul(hash ^ (char.codePointAt(0) ?? 0), 16777619) >>> 0;
  return 1_000_000 + (hash % 8_000_000);
};

// Storage tasks do not nest: sub-items follow as tasks of their own.
const flat = (list: readonly Entry[]): Entry[] =>
  list.flatMap((entry) => [entry, ...flat(entry.kids)]);

function renderList(entries: readonly Entry[]): string {
  let out = "";
  for (let from = 0; from < entries.length;) {
    const first = entries[from];
    if (!first) break;
    const kind = first.todo === undefined ? (first.ordered ? "ol" : "ul") : "task";
    const same = (entry: Entry) =>
      (entry.todo === undefined ? (entry.ordered ? "ol" : "ul") : "task") === kind;
    let to = from;
    while (entries[to] && same(entries[to] as Entry)) to++;
    const group = entries.slice(from, to);
    from = to;
    if (kind === "task") {
      // Storage tasks do not nest: sub-items follow as tasks of their own.
      out += `<ac:task-list>${flat(group)
        .map(
          (entry) =>
            `<ac:task><ac:task-id>${taskId(entry.body)}</ac:task-id><ac:task-status>${entry.todo ? "complete" : "incomplete"}</ac:task-status><ac:task-body>${inline(entry.body)}</ac:task-body></ac:task>`,
        )
        .join("")}</ac:task-list>`;
    } else
      out += `<${kind}>${group.map((entry) => `<li>${inline(entry.body)}${renderList(entry.kids)}</li>`).join("")}</${kind}>`;
  }
  return out;
}

/** Markdown as storage format: headings, lists (nested, to-dos), quotes, code, rules, tables, images, paragraphs. */
export function toStorage(markdown: string): string {
  const lines = markdown.replaceAll("\r\n", "\n").split("\n");
  const out: string[] = [];
  let roots: Entry[] = [];
  let stack: Entry[] = [];
  const closeList = () => {
    if (roots.length > 0) out.push(renderList(roots));
    roots = [];
    stack = [];
  };
  const special = (line: string) =>
    HEADING.test(line) ||
    FENCE.test(line) ||
    ITEM.test(line) ||
    line.startsWith(">") ||
    RULE.test(line) ||
    line.trim().startsWith("|");

  for (let at = 0; at < lines.length; at++) {
    const line = lines[at] ?? "";
    if (line.trim() === "") continue;
    const item = ITEM.exec(line);
    if (item) {
      const [, lead = "", mark = "", rest = ""] = item;
      const indent = width(lead);
      while (stack.length > 0 && (stack.at(-1)?.indent ?? 0) >= indent) stack.pop();
      const todo = /^\[([ xX])\]\s+(.*)$/u.exec(rest);
      const made: Entry = {
        indent,
        ordered: /^\d/u.test(mark),
        todo: todo ? todo[1] !== " " : undefined,
        body: todo ? (todo[2] ?? "") : rest,
        kids: [],
      };
      (stack.at(-1)?.kids ?? roots).push(made);
      stack.push(made);
      continue;
    }
    // Text indented under a list item continues it.
    const under = stack.at(-1);
    if (under && width(/^\s*/u.exec(line)?.[0] ?? "") > under.indent && !special(line)) {
      under.body += `\n${line.trim()}`;
      continue;
    }
    closeList();
    const fence = FENCE.exec(line);
    if (fence) {
      const body: string[] = [];
      for (
        at++;
        at < lines.length && !new RegExp(`^\\s*${fence[1]}\\s*$`, "u").test(lines[at] ?? "");
        at++
      )
        body.push(lines[at] ?? "");
      const given = (fence[2] ?? "").toLowerCase();
      const language = ALIASES[given] ?? given;
      out.push(
        `<ac:structured-macro ac:name="code" ac:schema-version="1">${LANGUAGES.includes(language) ? `<ac:parameter ac:name="language">${language}</ac:parameter>` : ""}<ac:plain-text-body>${cdata(body.join("\n"))}</ac:plain-text-body></ac:structured-macro>`,
      );
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      const level = (heading[1] ?? "#").length;
      out.push(`<h${level}>${inline(heading[2] ?? "")}</h${level}>`);
      continue;
    }
    if (RULE.test(line)) {
      out.push("<hr />");
      continue;
    }
    if (line.startsWith(">")) {
      const quoted: string[] = [];
      for (; at < lines.length && (lines[at] ?? "").startsWith(">"); at++)
        quoted.push((lines[at] ?? "").replace(/^>\s?/u, ""));
      at--;
      out.push(`<blockquote>${toStorage(quoted.join("\n"))}</blockquote>`);
      continue;
    }
    if (line.trim().startsWith("|") && SEPARATOR.test(lines[at + 1] ?? "")) {
      const rows = [cells(line)];
      for (at += 2; at < lines.length && (lines[at] ?? "").trim().startsWith("|"); at++)
        rows.push(cells(lines[at] ?? ""));
      at--;
      const columns = Math.max(...rows.map((row) => row.length));
      const render = (row: string[], tag: string) =>
        `<tr>${Array.from({ length: columns }, (_, column) => `<${tag}>${inline(row[column] ?? "")}</${tag}>`).join("")}</tr>`;
      out.push(
        `<table><tbody>${rows.map((row, index) => render(row, index === 0 ? "th" : "td")).join("")}</tbody></table>`,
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
    out.push(`<p>${inline(body.join("\n"))}</p>`);
  }
  closeList();
  return out.join("");
}
