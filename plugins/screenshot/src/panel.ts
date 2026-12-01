import { basename } from "node:path";
import { MODES, type Configuration, type Mode } from "./config.ts";
import { kilobytes } from "./files.ts";
import type { Attachable } from "./shrink.ts";

export type Node =
  | { kind: "text"; nodeId: string; text: string }
  | { kind: "button"; nodeId: string; label: string }
  | { kind: "group"; nodeId: string; label: string; children: Node[] }
  | { kind: "image"; nodeId: string; path: string; alt: string };

/** The node kinds a tree uses; the host requires a view to declare exactly these. */
export function interactionsOf(nodes: readonly Node[]): Node["kind"][] {
  const kinds = new Set<Node["kind"]>(["group"]);
  const walk = (node: Node) => {
    kinds.add(node.kind);
    if (node.kind === "group") node.children.forEach(walk);
  };
  nodes.forEach(walk);
  return [...kinds];
}

/** A picture taken in this session, as the panel shows it. */
export interface Shot {
  readonly path: string;
  readonly mode: Mode;
  readonly width: number;
  readonly height: number;
  readonly size: string;
  /** What Attach uses: the file itself or a smaller copy; undefined when it is too big and cannot be shrunk. */
  readonly attach: Attachable | undefined;
}

/** What the panel holds for a session. */
export interface View {
  readonly notice: string;
  readonly last: Shot | undefined;
}

/** A node id the host accepts is at most 256 bytes; a longer path gets no client button. */
const MAX_ID = 250;
const fits = (id: string) => Buffer.byteLength(id) <= MAX_ID;

const fill = (format: string, values: Record<string, string>) =>
  format.replace(/\{(\w+)\}/gu, (match, key: string) => values[key] ?? match);

/** The panel: the last picture with its buttons, then the buttons that take another. */
export function panelChildren(view: View, config: Configuration, imageDrawn: boolean): Node[] {
  const out: Node[] = [];
  if (view.notice !== "") out.push({ kind: "text", nodeId: "notice", text: view.notice });
  const last = view.last;
  if (last) {
    out.push({
      kind: "text",
      nodeId: "saved",
      text: fill(config.savedFormat, {
        name: basename(last.path),
        mode: last.mode,
        size: `${last.width}x${last.height}, ${last.size}`,
      }),
    });
    const attach = last.attach;
    if (attach) {
      if (config.preview && imageDrawn)
        out.push({ kind: "image", nodeId: "preview", path: attach.path, alt: basename(last.path) });
      if (attach.path !== last.path)
        out.push({
          kind: "text",
          nodeId: "shrunk",
          text: fill(config.shrunkFormat, {
            size: `${attach.width}x${attach.height}`,
            kb: attach.size,
          }),
        });
      const intent = `client:attach:${attach.path}`;
      if (fits(intent)) out.push({ kind: "button", nodeId: intent, label: config.attachLabel });
      else out.push({ kind: "text", nodeId: "path", text: attach.path });
    } else
      out.push({
        kind: "text",
        nodeId: "toobig",
        text: fill(config.tooBigText, {
          kb: last.size,
          limit: kilobytes(config.attachBytes),
          path: last.path,
        }),
      });
    if (fits(`client:copy:${last.path}`))
      out.push({ kind: "button", nodeId: `client:copy:${last.path}`, label: config.copyLabel });
    out.push({
      kind: "button",
      nodeId: `discard:${basename(last.path)}`,
      label: config.discardLabel,
    });
  } else out.push({ kind: "text", nodeId: "idle", text: config.idleText });
  const labels = {
    region: config.regionLabel,
    window: config.windowLabel,
    screen: config.screenLabel,
  };
  for (const mode of MODES)
    out.push({ kind: "button", nodeId: `shot:${mode}`, label: labels[mode] });
  out.push({ kind: "text", nodeId: "host", text: config.hostNote });
  return out;
}
