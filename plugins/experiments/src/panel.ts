import type { Configuration } from "./config.ts";
import { clip, limitOf, rowOf, standingLine } from "./report.ts";
import type { Session } from "./store.ts";

export type Tone = "neutral" | "info" | "success" | "warning" | "danger";
export type Node =
  | { kind: "text"; nodeId: string; text: string }
  | { kind: "button"; nodeId: string; label: string }
  | { kind: "badges"; nodeId: string; items: { label: string; tone: Tone }[] }
  | { kind: "progress"; nodeId: string; label: string; value: number; max: number }
  | {
      kind: "table";
      nodeId: string;
      columns: { label: string; align: "left" | "right" }[];
      rows: string[][];
    }
  | { kind: "group"; nodeId: string; label: string; children: Node[] };

/** The interaction kinds a tree uses; the host requires a view to declare exactly these. */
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

export const IDLE =
  "No experiment session yet. Ask the agent to optimise something measurable; it opens one with experiments.init.";

export function panelChildren(
  session: Session | null,
  config: Configuration,
  notice: string,
): Node[] {
  const out: Node[] = [];
  if (notice !== "") out.push({ kind: "text", nodeId: "notice", text: notice });
  if (!session) {
    out.push({ kind: "text", nodeId: "idle", text: IDLE });
    out.push({ kind: "button", nodeId: "refresh", label: "Refresh" });
    return out;
  }
  const kept = session.runs.filter((run) => run.status === "keep").length;
  out.push({
    kind: "badges",
    nodeId: "state",
    items: [
      { label: session.active ? "running" : "stopped", tone: session.active ? "info" : "neutral" },
      { label: session.branch, tone: "neutral" },
      { label: `segment ${session.segment}`, tone: "neutral" },
      { label: `${kept}/${session.runs.length} kept`, tone: kept > 0 ? "success" : "neutral" },
    ],
  });
  out.push({
    kind: "text",
    nodeId: "head",
    text: `${session.name}${session.goal === "" ? "" : ` — ${clip(session.goal, 200)}`}\n${standingLine(session)}\n$ ${clip(session.command, 160)}`,
  });
  const limit = limitOf(session, config);
  if (limit > 0)
    out.push({
      kind: "progress",
      nodeId: "limit",
      label: "Runs",
      value: Math.min(session.runs.length, limit),
      max: limit,
    });
  if (session.pending)
    out.push({
      kind: "text",
      nodeId: "pending",
      text: `Run #${session.pending.n} is waiting to be logged.`,
    });
  const shown = session.runs.toReversed().slice(0, config.runsShown);
  if (shown.length > 0) {
    out.push({
      kind: "table",
      nodeId: "runs",
      columns: [
        { label: "Run", align: "left" },
        { label: "Status", align: "left" },
        { label: session.metric.slice(0, 32), align: "right" },
        { label: "Change", align: "right" },
        { label: "What", align: "left" },
        { label: "Commit", align: "left" },
      ],
      rows: shown.map((run) => rowOf(session, run)),
    });
    const flagged = shown.filter((run) => run.flagged !== "");
    if (flagged.length > 0)
      out.push({
        kind: "badges",
        nodeId: "flagged",
        items: flagged.map((run) => ({ label: `#${run.n} flagged`, tone: "warning" as const })),
      });
    const hidden = session.runs.length - shown.length;
    if (hidden > 0)
      out.push({
        kind: "text",
        nodeId: "more",
        text: `${hidden} earlier run${hidden === 1 ? "" : "s"} not shown.`,
      });
  }
  if (session.notes !== "" || session.ideas.length > 0)
    out.push({
      kind: "group",
      nodeId: "notes",
      label: "Notes",
      children: [
        ...(session.notes === ""
          ? []
          : [{ kind: "text" as const, nodeId: "playbook", text: clip(session.notes, 1500) }]),
        ...(session.ideas.length === 0
          ? []
          : [
              {
                kind: "text" as const,
                nodeId: "ideas",
                text: `Ideas\n${session.ideas
                  .slice(-8)
                  .map((idea) => `- ${clip(idea, 120)}`)
                  .join("\n")}`,
              },
            ]),
      ],
    });
  out.push(
    session.active
      ? { kind: "button", nodeId: "stop", label: "Stop the session" }
      : { kind: "button", nodeId: "resume", label: "Resume the session" },
    { kind: "button", nodeId: "refresh", label: "Refresh" },
  );
  return out;
}
