import type { Meta, Result } from "./store.ts";

export type Node =
  | { kind: "text"; nodeId: string; text: string }
  | { kind: "group"; nodeId: string; label: string; children: Node[] };

export const IDLE =
  "No experiment yet. Set the benchmark and metric in the package settings, then /autoresearch start <name> <goal>.";
const SHOWN = 30;

const text = (nodeId: string, body: string): Node => ({ kind: "text", nodeId, text: body });

/** The dashboard: best so far, where to merge from, and the history (newest last). */
export function panelChildren(meta: Meta | undefined, results: readonly Result[]): Node[] {
  if (!meta) return [text("idle", IDLE)];
  const best = meta.best
    ? `Best so far: ${meta.best.metric} at ${meta.best.commit.slice(0, 12)} (${meta.direction === "min" ? "lower" : "higher"} is better)`
    : "No baseline yet";
  const rows = results
    .slice(-SHOWN)
    .map(
      (r) =>
        `${String(r.iteration).padStart(3)}  ${r.commit.slice(0, 8)}  ${String(r.metric ?? "-").padStart(12)}  ${r.kept ? "kept     " : "discarded"}  ${(r.durationMs / 1000).toFixed(1).padStart(7)}s  ${r.note}`,
    );
  const hidden = results.length - rows.length;
  return [
    text(
      "summary",
      `${meta.goal}\n${best}\nBranch ${meta.branch} · ${meta.ended ? `ended: ${meta.ended}` : "running"}\nMerge by hand: git merge ${meta.branch}`,
    ),
    {
      kind: "group",
      nodeId: "history",
      label: `History (${results.length} runs)`,
      children: [
        text(
          "rows",
          [
            " it  commit    metric        result     time  note",
            ...(hidden > 0 ? [`… ${hidden} earlier`] : []),
            ...rows,
          ].join("\n"),
        ),
      ],
    },
  ];
}
