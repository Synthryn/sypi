import type { Direction } from "./layout.ts";
import { cleanText, parseStyle, SyntaxProblem, sourceLines, type Style } from "./source.ts";

export type Shape =
  | "rect"
  | "round"
  | "stadium"
  | "subroutine"
  | "cylinder"
  | "circle"
  | "doublecircle"
  | "diamond"
  | "hexagon"
  | "parallelogram"
  | "parallelogram-alt"
  | "trapezoid"
  | "trapezoid-alt"
  | "flag"
  | "start"
  | "end"
  | "bar";

export interface FlowNode {
  readonly id: string;
  text: string;
  shape: Shape;
  style: Style;
}
export interface FlowEdge {
  readonly from: string;
  readonly to: string;
  readonly label: string;
  readonly line: "solid" | "dotted" | "thick" | "invisible";
  readonly head: "arrow" | "cross" | "circle" | "none";
  readonly tail: "arrow" | "cross" | "circle" | "none";
}
export interface Group {
  readonly id: string;
  readonly title: string;
  readonly parent: string | undefined;
  readonly members: string[];
}
export interface Flow {
  readonly direction: Direction;
  readonly nodes: Map<string, FlowNode>;
  readonly edges: FlowEdge[];
  readonly groups: Group[];
}

const OPENERS: readonly (readonly [string, readonly (readonly [string, Shape])[]])[] = [
  ["(((", [[")))", "doublecircle"]]],
  ["((", [["))", "circle"]]],
  ["([", [["])", "stadium"]]],
  ["[(", [[")]", "cylinder"]]],
  ["[[", [["]]", "subroutine"]]],
  ["{{", [["}}", "hexagon"]]],
  [
    "[/",
    [
      ["/]", "parallelogram"],
      ["\\]", "trapezoid"],
    ],
  ],
  [
    "[\\",
    [
      ["\\]", "parallelogram-alt"],
      ["/]", "trapezoid-alt"],
    ],
  ],
  ["(", [[")", "round"]]],
  ["[", [["]", "rect"]]],
  ["{", [["}", "diamond"]]],
  [">", [["]", "flag"]]],
];

const ID = /^[\p{L}\p{N}_\u0080-\uffff]+/u;
const LINKS = [
  // label before the arrow:  -- text -->   -. text .->   == text ==>
  { re: /^(<)?--\s+(.+?)\s+(-{2,}[>xo]|-{3,})/u, line: "solid" as const },
  { re: /^(<)?-\.\s+(.+?)\s+(\.+-[>xo]?|\.+-)/u, line: "dotted" as const },
  { re: /^(<)?==\s+(.+?)\s+(={2,}[>xo]|={3,})/u, line: "thick" as const },
  { re: /^([xo<])?(-\.+-)([>xo])?(?:\|([^|]*)\|)?/u, line: "dotted" as const },
  { re: /^([xo<])?(={2,})([>xo=])?(?:\|([^|]*)\|)?/u, line: "thick" as const },
  { re: /^([xo<])?(-{2,})([>xo-])?(?:\|([^|]*)\|)?/u, line: "solid" as const },
  { re: /^()(~{3,})()(?:\|([^|]*)\|)?/u, line: "invisible" as const },
];
const HEADS = { ">": "arrow", x: "cross", o: "circle", "<": "arrow" } as const;

interface Link {
  readonly line: FlowEdge["line"];
  readonly head: FlowEdge["head"];
  readonly tail: FlowEdge["tail"];
  readonly label: string;
  readonly length: number;
}

function readLink(text: string): Link | undefined {
  for (const form of LINKS) {
    const match = form.re.exec(text);
    if (!match) continue;
    const inline = form === LINKS[0] || form === LINKS[1] || form === LINKS[2];
    if (inline) {
      const closer = match[3] ?? "";
      const last = closer.slice(-1);
      return {
        line: form.line,
        head: HEADS[last as keyof typeof HEADS] ?? "none",
        tail: match[1] ? "arrow" : "none",
        label: cleanText(match[2] ?? ""),
        length: match[0].length,
      };
    }
    const tail = match[1] ? (HEADS[match[1] as keyof typeof HEADS] ?? "none") : "none";
    const head = HEADS[(match[3] ?? "") as keyof typeof HEADS] ?? "none";
    // Bare dashes with no head: a plain line.
    return {
      line: form.line,
      head: form.line === "invisible" ? "none" : head,
      tail,
      label: cleanText(match[4] ?? ""),
      length: match[0].length,
    };
  }
  return undefined;
}

interface Reader {
  readonly line: number;
  text: string;
  at: number;
}

/** A node reference at the reader: `id`, optionally with a shape and text, or `id:::class`. */
function readNode(reader: Reader): {
  id: string;
  text: string | undefined;
  shape: Shape | undefined;
  klass: string | undefined;
} {
  const rest = reader.text.slice(reader.at);
  const id = ID.exec(rest)?.[0];
  if (!id) throw new SyntaxProblem(`expected a node near "${rest.slice(0, 12)}"`, reader.line);
  reader.at += id.length;
  let text: string | undefined;
  let shape: Shape | undefined;
  const after = reader.text.slice(reader.at);
  for (const [open, closers] of OPENERS) {
    if (!after.startsWith(open)) continue;
    const from = open.length;
    if (after[from] === '"') {
      const end = after.indexOf('"', from + 1);
      if (end < 0) throw new SyntaxProblem("a quoted label is not closed", reader.line);
      const closer = closers.find(([c]) => after.startsWith(c, end + 1));
      if (!closer)
        throw new SyntaxProblem(`expected ${closers[0]?.[0]} after the label`, reader.line);
      text = after.slice(from + 1, end);
      shape = closer[1];
      reader.at += end + 1 + closer[0].length;
    } else {
      let best: { index: number; closer: readonly [string, Shape] } | undefined;
      for (const closer of closers) {
        const index = after.indexOf(closer[0], from);
        if (index >= 0 && (!best || index < best.index)) best = { index, closer };
      }
      if (!best)
        throw new SyntaxProblem(
          `"${open}" is not closed (expected ${closers[0]?.[0]})`,
          reader.line,
        );
      text = after.slice(from, best.index);
      shape = best.closer[1];
      reader.at += best.index + best.closer[0].length;
    }
    break;
  }
  let klass: string | undefined;
  const marked = /^:::([\w-]+)/u.exec(reader.text.slice(reader.at));
  if (marked) {
    klass = marked[1];
    reader.at += marked[0].length;
  }
  return { id, text: text === undefined ? undefined : cleanText(text), shape, klass };
}

const skip = (reader: Reader) => {
  while (reader.text[reader.at] === " " || reader.text[reader.at] === "\t") reader.at += 1;
};

/** Splits at `;` outside quotes and brackets. */
function statements(line: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let quoted = false;
  let start = 0;
  for (let i = 0; i < line.length; i += 1) {
    const char = line[i];
    if (char === '"') quoted = !quoted;
    else if (!quoted && (char === "[" || char === "(" || char === "{")) depth += 1;
    else if (!quoted && (char === "]" || char === ")" || char === "}")) depth -= 1;
    else if (!quoted && depth <= 0 && char === ";") {
      out.push(line.slice(start, i));
      start = i + 1;
    }
  }
  out.push(line.slice(start));
  return out.map((part) => part.trim()).filter((part) => part !== "");
}

const DIRECTIONS: Readonly<Record<string, Direction>> = {
  TD: "TB",
  TB: "TB",
  BT: "BT",
  LR: "LR",
  RL: "RL",
};

/** The flowchart in `source` (`graph` or `flowchart`). Throws a `SyntaxProblem` for text it cannot read. */
export function parseFlow(source: string): Flow {
  const flow: Flow = { direction: "TB", nodes: new Map(), edges: [], groups: [] };
  const classes = new Map<string, Style>();
  const assigned = new Map<string, string[]>();
  const stack: Group[] = [];
  let direction: Direction = "TB";
  let header = false;

  const node = (id: string, text?: string, shape?: Shape): FlowNode => {
    let known = flow.nodes.get(id);
    if (!known) {
      known = { id, text: id, shape: "rect", style: {} };
      flow.nodes.set(id, known);
    }
    if (text !== undefined) known.text = text;
    if (shape !== undefined) known.shape = shape;
    for (const group of stack) if (!group.members.includes(id)) group.members.push(id);
    return known;
  };

  for (const [number, line] of sourceLines(source)) {
    let text = line;
    if (!header) {
      const match = /^(?:graph|flowchart)(?:\s+(TD|TB|BT|LR|RL))?\s*(?:;|$)/iu.exec(text);
      if (!match) throw new SyntaxProblem('a flowchart starts with "graph" or "flowchart"', number);
      direction = DIRECTIONS[(match[1] ?? "TD").toUpperCase()] ?? "TB";
      header = true;
      text = text.slice(match[0].length).trim();
    }
    for (const statement of statements(text)) {
      const group = /^subgraph\s+(.+)$/u.exec(statement);
      if (group) {
        const named = /^([^\s[]+)\s*\[(.*)\]\s*$/u.exec(group[1] ?? "");
        const id = named?.[1] ?? (group[1] ?? "").trim();
        const entry: Group = {
          id,
          title: cleanText(named?.[2] ?? id),
          parent: stack[stack.length - 1]?.id,
          members: [],
        };
        flow.groups.push(entry);
        stack.push(entry);
      } else if (statement === "end") {
        if (stack.pop() === undefined) throw new SyntaxProblem('"end" without a subgraph', number);
      } else if (/^(direction|linkStyle|click|accTitle|accDescr|title)\b/u.test(statement)) {
        // Layout hints and interactions that a still picture cannot show.
      } else if (/^classDef\s/u.test(statement)) {
        const match = /^classDef\s+(\S+)\s+(.+)$/u.exec(statement);
        if (match)
          for (const name of (match[1] ?? "").split(","))
            classes.set(name, parseStyle(match[2] ?? ""));
      } else if (/^class\s/u.test(statement)) {
        const match = /^class\s+(\S+)\s+(\S+)$/u.exec(statement);
        if (match)
          for (const id of (match[1] ?? "").split(","))
            assigned.set(id, [...(assigned.get(id) ?? []), match[2] ?? ""]);
      } else if (/^style\s/u.test(statement)) {
        const match = /^style\s+(\S+)\s+(.+)$/u.exec(statement);
        if (match)
          node(match[1] ?? "").style = {
            ...node(match[1] ?? "").style,
            ...parseStyle(match[2] ?? ""),
          };
      } else readChain(statement, number);
    }
  }
  if (!header) throw new SyntaxProblem("the diagram is empty", 1);
  if (stack.length > 0)
    throw new SyntaxProblem(`subgraph "${stack[stack.length - 1]?.id}" is not closed by "end"`, 1);

  function readChain(statement: string, line: number): void {
    const reader: Reader = { line, text: statement, at: 0 };
    const group = (): FlowNode[] => {
      const members: FlowNode[] = [];
      for (;;) {
        skip(reader);
        const read = readNode(reader);
        const made = node(read.id, read.text, read.shape);
        if (read.klass) assigned.set(read.id, [...(assigned.get(read.id) ?? []), read.klass]);
        members.push(made);
        skip(reader);
        if (reader.text[reader.at] !== "&") return members;
        reader.at += 1;
      }
    };
    let previous = group();
    for (;;) {
      skip(reader);
      if (reader.at >= reader.text.length) return;
      const link = readLink(reader.text.slice(reader.at));
      if (!link)
        throw new SyntaxProblem(
          `unexpected "${reader.text.slice(reader.at, reader.at + 12)}"`,
          line,
        );
      reader.at += link.length;
      const next = group();
      for (const from of previous)
        for (const to of next)
          flow.edges.push({
            from: from.id,
            to: to.id,
            label: link.label,
            line: link.line,
            head: link.head,
            tail: link.tail,
          });
      previous = next;
    }
  }

  for (const [id, names] of assigned) {
    const target = flow.nodes.get(id);
    if (!target) continue;
    for (const name of names) target.style = { ...classes.get(name), ...target.style };
  }
  return { ...flow, direction };
}
