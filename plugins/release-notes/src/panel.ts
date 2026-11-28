export type Node =
  | { kind: "text"; nodeId: string; text: string }
  | { kind: "button"; nodeId: string; label: string }
  | { kind: "input"; nodeId: string; label: string; value: string; maxBytes: number }
  | { kind: "group"; nodeId: string; label: string; children: Node[] };

export interface View {
  readonly status: string;
  /** The range, version suggestion and counts, one line each. */
  readonly facts: readonly string[];
  /** The text in the range box. */
  readonly range: string;
  readonly markdown: string;
  /** The changelog edit as a diff, or a sentence saying why there is none. */
  readonly preview: string;
  readonly changelog: string;
  readonly canWrite: boolean;
  /** Whether the shown wording came from the writer role. */
  readonly polished: boolean;
  readonly canPolish: boolean;
}

export const RANGE_BYTES = 256;
/** Bytes of one text node; a host frame is 65536. */
const CLIP = 18_000;
const text = (nodeId: string, body: string): Node => ({ kind: "text", nodeId, text: body });
const button = (nodeId: string, label: string): Node => ({ kind: "button", nodeId, label });

export function clip(body: string, limit = CLIP): string {
  const bytes = Buffer.from(body);
  return bytes.length <= limit ? body : `${bytes.subarray(0, limit).toString("utf8")}\n… (cut)`;
}

export function panelChildren(view: View): Node[] {
  // The buttons come before the long texts: the panel scrolls and Write must stay in view.
  return [
    text("status", view.status),
    ...view.facts.map((fact, at) => text(`fact:${at}`, fact)),
    {
      kind: "input",
      nodeId: "range",
      label: "Range (from..to; empty = since the latest release)",
      value: view.range,
      maxBytes: RANGE_BYTES,
    },
    ...(view.canWrite ? [button("write", `Write to ${view.changelog}`)] : []),
    ...(view.canPolish && !view.polished ? [button("polish", "Polish with the writer")] : []),
    ...(view.polished ? [button("offline", "Use the offline draft")] : []),
    {
      kind: "group",
      nodeId: "draft",
      label: view.polished ? "Release notes (polished)" : "Release notes (offline draft)",
      children: [text("draft:text", clip(view.markdown))],
    },
    {
      kind: "group",
      nodeId: "changelog",
      label: `Changes to ${view.changelog}`,
      children: [text("changelog:diff", clip(view.preview))],
    },
  ];
}

/** The interaction kinds a tree uses; the host requires a view to declare exactly these. */
export function interactionsOf(nodes: readonly Node[]): ("text" | "button" | "group" | "input")[] {
  const kinds = new Set<Node["kind"]>(["group"]);
  const walk = (list: readonly Node[]) => {
    for (const node of list) {
      kinds.add(node.kind);
      if (node.kind === "group") walk(node.children);
    }
  };
  walk(nodes);
  return [...kinds];
}
