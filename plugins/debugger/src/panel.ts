import type { Breakpoint, Frame, State } from "./session.ts";
import { place, shortPath } from "./results.ts";
import { clip } from "sypi/sdk/host";

export type Node =
  | { kind: "text"; nodeId: string; text: string }
  | { kind: "button"; nodeId: string; label: string }
  | { kind: "group"; nodeId: string; label: string; children: Node[] };

interface PanelData {
  readonly state: State;
  readonly headline: string;
  readonly adapters: readonly { id: string; ready: boolean; note: string }[];
  readonly frames: readonly Frame[];
  /** Node.js internal frames left out of `frames`. */
  readonly hiddenFrames: number;
  readonly breakpoints: readonly Breakpoint[];
  readonly tail: string;
  readonly workspace: string;
  readonly notice: string;
}

const text = (nodeId: string, value: string): Node => ({ kind: "text", nodeId, text: value });

export function panelChildren(data: PanelData): Node[] {
  const live = data.state === "running" || data.state === "stopped";
  const controls: Node[] =
    data.state === "stopped"
      ? [
          { kind: "button", nodeId: "ctl:continue", label: "Continue" },
          { kind: "button", nodeId: "ctl:over", label: "Step over" },
          { kind: "button", nodeId: "ctl:in", label: "Step in" },
          { kind: "button", nodeId: "ctl:out", label: "Step out" },
        ]
      : data.state === "running"
        ? [{ kind: "button", nodeId: "ctl:pause", label: "Pause" }]
        : [];
  if (live) controls.push({ kind: "button", nodeId: "ctl:stop", label: "Stop debugging" });
  return [
    ...(data.notice === "" ? [] : [text("notice", data.notice)]),
    {
      kind: "group",
      nodeId: "session",
      label: "Session",
      children: [
        text("headline", data.headline),
        ...(live
          ? []
          : data.adapters.map((a) =>
              text(
                `adapter:${a.id}`,
                `${a.id}: ${a.ready ? "ready, " : "missing, "}${clip(a.note, 200)}`,
              ),
            )),
        ...controls,
      ],
    },
    {
      kind: "group",
      nodeId: "stack",
      label: "Call stack",
      children:
        data.frames.length === 0
          ? [
              text(
                "stack-empty",
                data.state === "stopped"
                  ? "No frames."
                  : "Stack is shown while the program is stopped.",
              ),
            ]
          : [
              ...data.frames.map((frame, index) =>
                text(`frame:${index}`, `${index}  ${frame.name}  ${place(data.workspace, frame)}`),
              ),
              ...(data.hiddenFrames === 0
                ? []
                : [text("frames-hidden", `${data.hiddenFrames} Node.js internal frames hidden`)]),
            ],
    },
    {
      kind: "group",
      nodeId: "breakpoints",
      label: "Breakpoints",
      children:
        data.breakpoints.length === 0
          ? [
              text(
                "bp-empty",
                "No breakpoints. Ask the agent to set one, or use debug.breakpoints.",
              ),
            ]
          : data.breakpoints.flatMap((bp, index): Node[] => {
              const where = `${shortPath(data.workspace, bp.file)}:${bp.actual ?? bp.line}`;
              const status =
                bp.message ?? (bp.verified ? "set" : live ? "pending" : "waiting for launch");
              return [
                text(
                  `bp:${index}`,
                  `${where}${bp.condition === undefined ? "" : `  if ${clip(bp.condition, 60)}`}  ·  ${status}`,
                ),
                { kind: "button", nodeId: `clear:${index}`, label: `Clear ${where}` },
              ];
            }),
    },
    {
      kind: "group",
      nodeId: "output",
      label: "Program output",
      children: [
        text(
          "tail",
          data.tail.trim() === ""
            ? "Nothing printed yet."
            : data.tail.trimEnd().split("\n").slice(-8).join("\n"),
        ),
      ],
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
