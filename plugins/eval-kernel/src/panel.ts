import type { Configuration } from "./config.ts";
import type { Language, Status } from "./kernel.ts";

export type Node =
  | { kind: "text"; nodeId: string; text: string }
  | { kind: "button"; nodeId: string; label: string }
  | { kind: "group"; nodeId: string; label: string; children: Node[] };

export interface Recent {
  readonly at: number;
  readonly language: Language;
  readonly cell: number;
  readonly preview: string;
  readonly durationMs: number;
  readonly ok: boolean;
}
export const MAX_RECENT = 8;
export const LABEL: Record<Language, string> = { python: "Python", javascript: "JavaScript" };

export function ago(now: number, at: number): string {
  const seconds = Math.max(0, Math.round((now - at) / 1000));
  if (seconds < 60) return "just now";
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)} h ago`;
  return `${Math.floor(seconds / 86400)} d ago`;
}
const took = (ms: number) => (ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`);
const clip = (value: string, limit: number) =>
  value.length > limit ? `${value.slice(0, limit - 1)}…` : value;

function kernelGroup(status: Status, now: number): Node {
  const { language } = status;
  const facts =
    status.state === "off"
      ? [
          "not running",
          status.cells > 0 ? `${status.cells} cells ran before` : "starts with the first cell",
        ]
      : [
          status.state === "busy" ? "running a cell" : "idle",
          status.version === "" ? "" : `version ${status.version}`,
          `pid ${status.pid ?? "?"}`,
          `${status.cells} ${status.cells === 1 ? "cell" : "cells"}`,
          status.lastMs === undefined ? "" : `last ${took(status.lastMs)}`,
          status.startedAt === undefined ? "" : `up since ${ago(now, status.startedAt)}`,
        ];
  return {
    kind: "group",
    nodeId: `kernel:${language}`,
    label: LABEL[language],
    children: [
      { kind: "text", nodeId: `facts:${language}`, text: facts.filter(Boolean).join("  ·  ") },
      ...(status.state === "off"
        ? []
        : [{ kind: "button" as const, nodeId: `reset:${language}`, label: `Reset ${language}` }]),
    ],
  };
}

export function panelChildren(
  statuses: readonly Status[],
  recent: readonly Recent[],
  notice: string,
  config: Configuration,
  now: number,
): Node[] {
  return [
    ...(notice === "" ? [] : [{ kind: "text" as const, nodeId: "notice", text: notice }]),
    {
      kind: "group",
      nodeId: "kernels",
      label: "Kernels",
      children: statuses.map((status) => kernelGroup(status, now)),
    },
    {
      kind: "group",
      nodeId: "recent",
      label: "Recent cells",
      children:
        recent.length === 0
          ? [{ kind: "text", nodeId: "idle", text: "No code has run in this session yet." }]
          : recent.map((entry, index) => ({
              kind: "text" as const,
              nodeId: `recent:${index}`,
              text: [
                LABEL[entry.language],
                `cell ${entry.cell}`,
                clip(entry.preview, 80),
                took(entry.durationMs),
                entry.ok ? "ok" : "failed",
                ago(now, entry.at),
              ].join("  ·  "),
            })),
    },
    {
      kind: "text",
      nodeId: "limits",
      text: `timeout ${config.timeoutSeconds}s (max ${config.maxTimeoutSeconds}s)  ·  output cap ${config.maxOutputBytes} bytes  ·  ${config.idleMinutes === 0 ? "kept until reset" : `stopped after ${config.idleMinutes} min idle`}  ·  images in ${config.outputDirectory}`,
    },
  ];
}

/** The interaction kinds a tree uses; the host requires a view to declare exactly these. */
export function interactionsOf(nodes: readonly Node[]): ("text" | "button" | "group")[] {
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
