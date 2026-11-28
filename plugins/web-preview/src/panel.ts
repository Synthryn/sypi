import { basename } from "node:path";
import type { Configuration } from "./config.ts";
import type { Phase } from "./server.ts";
import type { Shot } from "./shots.ts";

type Tone = "neutral" | "info" | "success" | "warning" | "danger";
export type Node =
  | { kind: "text"; nodeId: string; text: string }
  | { kind: "button"; nodeId: string; label: string }
  | { kind: "input"; nodeId: string; label: string; value: string; maxBytes: number }
  | { kind: "group"; nodeId: string; label: string; children: Node[] }
  | { kind: "code"; nodeId: string; language: string; text: string }
  | { kind: "image"; nodeId: string; path: string; alt: string }
  | { kind: "badges"; nodeId: string; items: { label: string; tone: Tone }[] };

/** Which of the optional node kinds the client draws; the others become plain text. */
export interface Drawn {
  readonly badges: boolean;
  readonly code: boolean;
  readonly image: boolean;
}

/** The node kinds a tree uses; the host requires a view to declare exactly these. */
export function interactionsOf(nodes: readonly Node[]): Node["kind"][] {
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

export interface PanelInput {
  readonly config: Configuration;
  readonly server: {
    readonly phase: Phase;
    readonly label: string;
    readonly url: string | undefined;
    readonly exitCode: number | null;
    readonly lines: readonly string[];
    readonly errors: readonly string[];
  };
  readonly notice: string;
  readonly shots: readonly Shot[];
  /** Whether and how pictures can be taken, in words. */
  readonly captureNote: string;
  /** A message the person can send so the agent takes a picture itself; undefined when it cannot. */
  readonly askAgent: string | undefined;
  readonly page: string;
  readonly drawn: Drawn;
}

const STATUS: Readonly<Record<Phase, { text: string; tone: Tone }>> = {
  stopped: { text: "Stopped", tone: "neutral" },
  starting: { text: "Starting", tone: "info" },
  ready: { text: "Running", tone: "success" },
  failed: { text: "Failed", tone: "danger" },
};
/** A node id the host accepts is at most 256 bytes; a longer path or message gets no client button. */
const MAX_ID = 250;
const fits = (id: string) => Buffer.byteLength(id) <= MAX_ID;
const tail = (lines: readonly string[], count: number) =>
  lines.slice(Math.max(0, lines.length - count));

function block(nodeId: string, text: string, drawn: Drawn): Node {
  return drawn.code ? { kind: "code", nodeId, language: "", text } : { kind: "text", nodeId, text };
}

function shotNodes(shot: Shot, at: number, config: Configuration, drawn: Drawn): Node {
  const id = `shot${at}`;
  const children: Node[] = [
    {
      kind: "text",
      nodeId: `${id}-info`,
      text: `${shot.width}x${shot.height}, ${shot.kilobytes} KB, ${shot.url}`,
    },
  ];
  if (config.preview && drawn.image)
    children.push({
      kind: "image",
      nodeId: `${id}-image`,
      path: shot.path,
      alt: basename(shot.path),
    });
  const attach = `client:attach:${shot.path}`;
  if (shot.kilobytes > config.attachMaxKilobytes)
    children.push({
      kind: "text",
      nodeId: `${id}-big`,
      text: `Too large to attach (${config.attachMaxKilobytes} KB is the limit): use a smaller viewport. ${shot.path}`,
    });
  else if (fits(attach))
    children.push({ kind: "button", nodeId: attach, label: "Attach to message" });
  else children.push({ kind: "text", nodeId: `${id}-path`, text: shot.path });
  if (fits(`client:copy:${shot.path}`))
    children.push({ kind: "button", nodeId: `client:copy:${shot.path}`, label: "Copy path" });
  children.push({ kind: "button", nodeId: `discard:${basename(shot.path)}`, label: "Discard" });
  return { kind: "group", nodeId: id, label: shot.name, children };
}

export function panelChildren(view: PanelInput): Node[] {
  const { config, server, drawn } = view;
  const out: Node[] = [];
  const status = STATUS[server.phase];
  const summary = server.url ?? server.label;
  if (drawn.badges)
    out.push({
      kind: "badges",
      nodeId: "status",
      items: [
        { label: status.text, tone: status.tone },
        ...(summary === "" ? [] : [{ label: summary, tone: "neutral" as const }]),
      ],
    });
  else
    out.push({
      kind: "text",
      nodeId: "status",
      text: `${status.text}${summary === "" ? "" : `: ${summary}`}`,
    });
  if (view.notice !== "") out.push({ kind: "text", nodeId: "notice", text: view.notice });
  if (server.phase === "ready" || server.phase === "starting")
    out.push({ kind: "button", nodeId: "stop", label: "Stop server" });
  if (server.phase === "ready") out.push({ kind: "button", nodeId: "restart", label: "Restart" });
  else if (server.phase !== "starting")
    out.push({ kind: "button", nodeId: "start", label: "Start server" });
  out.push({ kind: "button", nodeId: "refresh", label: "Refresh" });
  if (server.url !== undefined && fits(`client:copy:${server.url}`))
    out.push({ kind: "button", nodeId: `client:copy:${server.url}`, label: "Copy URL" });
  if (server.phase === "failed" && server.exitCode !== null)
    out.push({
      kind: "text",
      nodeId: "exit",
      text: `The server ended with exit code ${server.exitCode}.`,
    });
  const errors = tail(server.errors, config.errorLines);
  if (errors.length > 0)
    out.push({
      kind: "group",
      nodeId: "errors",
      label: "Errors",
      children: [block("errors-text", errors.join("\n"), drawn)],
    });
  const lines = tail(server.lines, config.logLines);
  if (lines.length > 0)
    out.push({
      kind: "group",
      nodeId: "log",
      label: "Server log",
      children: [block("log-text", lines.join("\n"), drawn)],
    });
  out.push({
    kind: "input",
    nodeId: "page",
    label: `Screenshot a page (now ${view.page})`,
    value: "",
    maxBytes: 512,
  });
  if (server.phase === "ready" && config.capture !== "off") {
    for (const size of config.viewports)
      out.push({
        kind: "button",
        nodeId: `shot:${size.name}`,
        label: `${size.name} ${size.width}x${size.height}`,
      });
    out.push({ kind: "button", nodeId: "shots", label: "All sizes" });
  }
  out.push({ kind: "text", nodeId: "capture", text: view.captureNote });
  if (view.askAgent !== undefined && fits(`client:insert:${view.askAgent}`))
    out.push({
      kind: "button",
      nodeId: `client:insert:${view.askAgent}`,
      label: "Ask the agent to screenshot",
    });
  view.shots.forEach((shot, at) => out.push(shotNodes(shot, at, config, drawn)));
  return out;
}
