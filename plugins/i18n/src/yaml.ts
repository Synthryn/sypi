/**
 * The YAML locale files use: nested maps, scalar values (plain, quoted, block `|` and `>`), scalar lists.
 * Anything else (anchors with merges, lists of maps, flow maps) is reported, never guessed.
 */
export interface YNode {
  /** Keys from the root; a list item is `[n]`. */
  readonly path: readonly string[];
  readonly indent: number;
  /** Zero-based first line. */
  readonly line: number;
  /** One past the last line of the node and everything below it. */
  end: number;
  /** The text of a leaf; undefined for a map. */
  value?: string;
}

const BLANK = /^\s*(?:#.*)?$/u;
const KEY =
  /^(?:"((?:[^"\\]|\\.)*)"|'((?:[^']|'')*)'|([^\s#'":[\]{},&*!|>%@`-][^:#]*?|-[^\s:][^:#]*?))\s*:(?:\s+(.*)|)$/u;

const indentOf = (line: string) => line.length - line.trimStart().length;

/** A path as a flat key: `a.b[0]`. */
export const keyOf = (path: readonly string[]) =>
  path.reduce(
    (all, part) => (part.startsWith("[") ? `${all}${part}` : all === "" ? part : `${all}.${part}`),
    "",
  );

function unquote(raw: string, quote: string): string {
  if (quote === "'") return raw.replaceAll("''", "'");
  try {
    return JSON.parse(`"${raw}"`) as string;
  } catch {
    return raw.replace(/\\(.)/gu, "$1");
  }
}

/** Where a quoted scalar starting at `text[0]` ends on this line, or -1. */
function closing(text: string, quote: string): number {
  for (let at = 1; at < text.length; at++) {
    if (quote === '"' && text[at] === "\\") at++;
    else if (text[at] === quote) {
      if (quote === "'" && text[at + 1] === "'") at++;
      else return at;
    }
  }
  return -1;
}

export function yamlNodes(text: string): { nodes: YNode[]; problems: string[] } {
  const lines = text.split("\n").map((line) => line.replace(/\r$/u, ""));
  const nodes: YNode[] = [];
  const problems: string[] = [];
  const stack: YNode[] = [];
  const counts = new Map<YNode | undefined, number>();
  /** The indent of the next content line, one more when it is a list item level with the key. */
  const nextIndent = (from: number, key = -1) => {
    for (let at = from; at < lines.length; at++) {
      const next = lines[at] ?? "";
      if (BLANK.test(next) || /^(---|\.\.\.)/u.test(next)) continue;
      return indentOf(next) === key && /^\s*-(\s|$)/u.test(next) ? key + 1 : indentOf(next);
    }
    return -1;
  };
  const finish = (node: YNode, last: number) => {
    for (const parent of stack) parent.end = Math.max(parent.end, last + 1);
    node.end = Math.max(node.end, last + 1);
  };
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index] ?? "";
    if (BLANK.test(line) || /^(---|\.\.\.)/u.test(line)) continue;
    if (line.includes("\t") && /^\s*\t/u.test(line)) {
      problems.push(`line ${index + 1}: tabs cannot indent YAML`);
      continue;
    }
    const indent = indentOf(line);
    const body = line.trim();
    const listItem = body.startsWith("- ") || body === "-";
    while (stack.length > 0 && (stack.at(-1) as YNode).indent >= indent + (listItem ? 1 : 0))
      stack.pop();
    const parent = stack.at(-1);
    let path: string[];
    let rest: string;
    if (listItem) {
      const item = body
        .slice(1)
        .trim()
        .replace(/\s+#.*$/u, "");
      if (KEY.test(item) && !/^["'].*["']$/u.test(item)) {
        problems.push(`line ${index + 1}: lists of maps are not supported`);
        continue;
      }
      const n = counts.get(parent) ?? 0;
      counts.set(parent, n + 1);
      path = [...(parent?.path ?? []), `[${n}]`];
      rest = item;
    } else {
      const match = KEY.exec(body);
      if (!match) {
        problems.push(`line ${index + 1}: not understood`);
        continue;
      }
      path = [
        ...(parent?.path ?? []),
        match[1] !== undefined
          ? unquote(match[1], '"')
          : match[2] !== undefined
            ? unquote(match[2], "'")
            : (match[3] ?? "").trim(),
      ];
      rest = (match[4] ?? "").trim();
    }
    const node: YNode = { path, indent, line: index, end: index + 1 };
    const isItem = (path.at(-1) ?? "").startsWith("[");
    if (rest === "" && !isItem && nextIndent(index + 1, indent) > indent) {
      nodes.push(node);
      finish(node, index);
      stack.push(node);
      continue;
    }
    let last = index;
    if (/^[|>][+-]?\d*\s*(?:#.*)?$/u.test(rest)) {
      const block: string[] = [];
      let blockIndent = -1;
      let at = index + 1;
      for (; at < lines.length; at++) {
        const next = lines[at] ?? "";
        if (next.trim() === "") {
          block.push("");
          continue;
        }
        if (indentOf(next) <= indent) break;
        if (blockIndent < 0) blockIndent = indentOf(next);
        block.push(next.slice(Math.min(blockIndent, indentOf(next))));
      }
      while (block.at(-1) === "") block.pop();
      last = index + block.length;
      node.value = rest.startsWith("|")
        ? block.join("\n")
        : block.join(" ").replace(/ {2,}/gu, " ");
    } else if (rest.startsWith('"') || rest.startsWith("'")) {
      const quote = rest[0] as string;
      let joined = rest;
      let end = closing(joined, quote);
      let at = index;
      while (end < 0 && at + 1 < lines.length) {
        joined += ` ${(lines[++at] ?? "").trim()}`;
        end = closing(joined, quote);
      }
      if (end < 0) {
        problems.push(`line ${index + 1}: unterminated string`);
        continue;
      }
      node.value = unquote(joined.slice(1, end), quote);
      last = at;
    } else {
      let plain = rest.replace(/\s+#.*$/u, "");
      let at = index;
      while (nextIndent(at + 1) > indent && !BLANK.test(lines[at + 1] ?? ""))
        plain += ` ${(lines[++at] ?? "").trim()}`;
      node.value = plain === "~" || plain === "null" ? "" : plain;
      last = at;
    }
    nodes.push(node);
    finish(node, last);
  }
  return { nodes, problems };
}

/** The leaves of the nodes, below `skip` leading path segments (a Rails file's locale root). */
export function yamlEntries(
  nodes: readonly YNode[],
  skip: number,
): { key: string; value: string }[] {
  return nodes
    .filter((node) => node.value !== undefined)
    .map((node) => ({ key: keyOf(node.path.slice(skip)), value: node.value ?? "" }));
}
