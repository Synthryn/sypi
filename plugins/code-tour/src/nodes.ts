export type Tone = "neutral" | "info" | "success" | "warning" | "danger";
export type Node =
  | { kind: "text"; nodeId: string; text: string }
  | { kind: "button"; nodeId: string; label: string; icon?: string }
  | {
      kind: "input";
      nodeId: string;
      label: string;
      value: string;
      maxBytes: number;
      multiline?: true;
      rows?: number;
    }
  | {
      kind: "choice";
      nodeId: string;
      label: string;
      options: { id: string; label: string; icon?: string }[];
      selectedId: string | null;
    }
  | { kind: "group"; nodeId: string; label: string; children: Node[] }
  | { kind: "badges"; nodeId: string; items: { label: string; tone: Tone }[] }
  | { kind: "code"; nodeId: string; language: string; text: string }
  | { kind: "progress"; nodeId: string; label: string; value: number; max: number };
export type NodeKind = Node["kind"];

/** The node kinds a tree uses; the host requires a view to declare exactly these. */
export function interactionsOf(nodes: readonly Node[]): NodeKind[] {
  const kinds = new Set<NodeKind>(["group"]);
  const walk = (list: readonly Node[]) => {
    for (const node of list) {
      kinds.add(node.kind);
      if (node.kind === "group") walk(node.children);
    }
  };
  walk(nodes);
  return [...kinds];
}

/** Which of the optional node kinds the client draws; the others become plain text. */
export interface Drawn {
  readonly badges: boolean;
  readonly code: boolean;
  readonly progress: boolean;
}

export const text = (nodeId: string, body: string): Node => ({ kind: "text", nodeId, text: body });
export const button = (nodeId: string, label: string, icon?: string): Node => ({
  kind: "button",
  nodeId,
  label,
  ...(icon === undefined ? {} : { icon }),
});
export const input = (
  nodeId: string,
  label: string,
  value: string,
  maxBytes: number,
  rows?: number,
): Node => ({
  kind: "input",
  nodeId,
  label,
  value,
  maxBytes,
  ...(rows === undefined ? {} : { multiline: true as const, rows }),
});

export function badgesNode(
  nodeId: string,
  items: { label: string; tone: Tone }[],
  drawn: Drawn,
): Node {
  return drawn.badges
    ? { kind: "badges", nodeId, items }
    : { kind: "text", nodeId, text: items.map((item) => item.label).join("  ·  ") };
}

export const codeNode = (nodeId: string, language: string, body: string, drawn: Drawn): Node =>
  drawn.code
    ? { kind: "code", nodeId, language, text: body }
    : { kind: "text", nodeId, text: body };

export const progressNode = (
  nodeId: string,
  label: string,
  value: number,
  max: number,
  drawn: Drawn,
): Node =>
  drawn.progress
    ? { kind: "progress", nodeId, label, value, max }
    : { kind: "text", nodeId, text: `${label}: ${value} of ${max}` };
