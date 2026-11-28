import type { Flow, FlowNode, Group } from "./flow-parse.ts";
import { cleanText, SyntaxProblem, sourceLines } from "./source.ts";
import type { Direction } from "./layout.ts";

const DIRECTIONS: Readonly<Record<string, Direction>> = {
  TB: "TB",
  TD: "TB",
  BT: "BT",
  LR: "LR",
  RL: "RL",
};

/** The state diagram in `source` as a flow: states are rounded boxes, `[*]` the start and end marks. */
export function parseState(source: string): Flow {
  const nodes = new Map<string, FlowNode>();
  const edges: Flow["edges"] = [];
  const groups: Group[] = [];
  const stack: Group[] = [];
  const titles = new Map<string, string>();
  const notes = new Map<string, string[]>();
  let direction: Direction = "TB";
  let header = false;
  let note = false;

  const state = (id: string): FlowNode => {
    let node = nodes.get(id);
    if (!node) {
      node = { id, text: id, shape: "round", style: {} };
      nodes.set(id, node);
    }
    for (const group of stack) if (!group.members.includes(id)) group.members.push(id);
    return node;
  };
  const mark = (kind: "start" | "end"): FlowNode => {
    const scope = stack[stack.length - 1]?.id ?? "";
    const id = `${scope}[*]${kind}`;
    const node = state(id);
    node.shape = kind;
    node.text = "";
    return node;
  };

  for (const [number, text] of sourceLines(source)) {
    if (!header) {
      if (!/^stateDiagram(-v2)?\s*$/u.test(text))
        throw new SyntaxProblem('a state diagram starts with "stateDiagram-v2"', number);
      header = true;
      continue;
    }
    if (note) {
      note = !/^end\s+note$/u.test(text);
      continue;
    }
    let match: RegExpExecArray | null;
    if (/^note\b/u.test(text)) note = !/:/u.test(text);
    else if (text === "--" || /^(accTitle|accDescr|classDef|class|style|click)\b/u.test(text))
      continue;
    else if ((match = /^direction\s+(TB|TD|BT|LR|RL)$/u.exec(text))) {
      if (stack.length === 0) direction = DIRECTIONS[match[1] ?? "TB"] ?? "TB";
    } else if ((match = /^state\s+"([^"]*)"\s+as\s+(\w+)\s*(\{)?$/u.exec(text))) {
      titles.set(match[2] ?? "", cleanText(match[1] ?? ""));
      state(match[2] ?? "");
      if (match[3]) open(match[2] ?? "");
    } else if ((match = /^state\s+(\w+)\s+<<(choice|fork|join)>>$/u.exec(text))) {
      const node = state(match[1] ?? "");
      node.shape = match[2] === "choice" ? "diamond" : "bar";
      node.text = "";
    } else if ((match = /^state\s+(\w+)\s*\{$/u.exec(text))) {
      state(match[1] ?? "");
      open(match[1] ?? "");
    } else if (text === "}") {
      if (stack.pop() === undefined)
        throw new SyntaxProblem('"}" without a composite state', number);
    } else if ((match = /^(\[\*\]|\w+)\s*-->\s*(\[\*\]|\w+)\s*(?::\s*(.*))?$/u.exec(text))) {
      const from = match[1] === "[*]" ? mark("start") : state(match[1] ?? "");
      const to = match[2] === "[*]" ? mark("end") : state(match[2] ?? "");
      edges.push({
        from: from.id,
        to: to.id,
        label: cleanText(match[3] ?? ""),
        line: "solid",
        head: "arrow",
        tail: "none",
      });
    } else if ((match = /^(\w+)\s*:\s*(.+)$/u.exec(text))) {
      state(match[1] ?? "");
      notes.set(match[1] ?? "", [...(notes.get(match[1] ?? "") ?? []), cleanText(match[2] ?? "")]);
    } else if ((match = /^(\w+)$/u.exec(text))) state(match[1] ?? "");
    else throw new SyntaxProblem(`unexpected "${text.slice(0, 20)}"`, number);
  }
  if (!header) throw new SyntaxProblem("the diagram is empty", 1);
  if (stack.length > 0)
    throw new SyntaxProblem(
      `composite state "${stack[stack.length - 1]?.id}" is not closed by "}"`,
      1,
    );
  for (const node of nodes.values()) {
    if (node.shape !== "round") continue;
    const lines = notes.get(node.id);
    node.text = [titles.get(node.id) ?? node.id, ...(lines ?? [])].join("\n");
  }
  // A composite state is its box: arrows to it enter its first member, arrows from it leave its last.
  for (const group of groups) {
    nodes.delete(group.id);
    for (const outer of groups) {
      const at = outer.members.indexOf(group.id);
      if (at >= 0) outer.members.splice(at, 1);
    }
    const inner = group.members.filter((id) => nodes.has(id));
    const first = inner[0];
    const last = inner[inner.length - 1];
    if (first === undefined || last === undefined) continue;
    for (const [at, edge] of edges.entries())
      edges[at] = {
        ...edge,
        to: edge.to === group.id ? first : edge.to,
        from: edge.from === group.id ? last : edge.from,
      };
  }
  const known = edges.filter((edge) => nodes.has(edge.from) && nodes.has(edge.to));
  return { direction, nodes, edges: known, groups };

  function open(id: string): void {
    const group: Group = {
      id,
      title: titles.get(id) ?? id,
      parent: stack[stack.length - 1]?.id,
      members: [],
    };
    groups.push(group);
    stack.push(group);
  }
}
