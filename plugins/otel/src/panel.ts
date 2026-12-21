import { SETUP, type Configuration } from "./config.ts";
import type { Exporter } from "./exporter.ts";
import type { Metrics } from "./metrics.ts";
import { plural } from "@synthryn/sypi/sdk/host";

export type Node =
  | { kind: "text"; nodeId: string; text: string }
  | { kind: "button"; nodeId: string; label: string; icon?: string }
  | { kind: "group"; nodeId: string; label: string; children: Node[] };
export type NodeKind = Node["kind"];

export const IDLE =
  "OpenTelemetry export: press Refresh for the collector, the queue and the last export.";

const text = (nodeId: string, body: string): Node => ({ kind: "text", nodeId, text: body });
const when = (ms: number | null) =>
  ms === null ? "never" : `${new Date(ms).toISOString().slice(0, 19).replace("T", " ")} UTC`;

/** The status lines of one profile's export. */
export function statusLines(config: Configuration, exporter: Exporter, metrics: Metrics): string[] {
  const { destination } = config;
  if (!destination) return [SETUP];
  const s = exporter.stats;
  return [
    `Collector: ${destination.url} (traces ${config.tracesPath}${config.exportMetrics ? `, metrics ${config.metricsPath}` : ", no metrics"})`,
    config.enabled ? "Export is on." : "Export is paused in the package settings.",
    `Last export: ${when(s.lastAtMs)}, ${s.lastOk === null ? "nothing sent yet" : s.lastOk ? "ok" : "failed"} (${s.lastDetail})`,
    `Queued: ${plural(exporter.queued, "span")} of ${config.queueSpans}${exporter.waiting ? "; waiting before the next try" : ""}`,
    `Exported: ${plural(s.exportedSpans, "span")} from ${plural(s.exportedRuns, "run")}; ${plural(s.unsampledRuns, "run")} not sampled`,
    `Failures: ${s.failures}; dropped: ${plural(s.droppedSpans, "span")}${metrics.dropped > 0 ? `; ${plural(metrics.dropped, "counter increment")} over the series limit` : ""}`,
    `Sampling ${config.samplingPercent}%; tool names ${config.includeToolNames ? "on" : "off"}; model names ${config.includeModelNames ? "on" : "off"}; no message text, arguments or output is ever sent.`,
  ];
}

export function panelChildren(lines: readonly string[], notice: string, connected = true): Node[] {
  return [
    ...(notice === "" ? [] : [text("notice", notice)]),
    ...lines.map((line, index) => text(`status-${index}`, line)),
    ...(connected
      ? []
      : [
          { kind: "button" as const, nodeId: "client:connect:api", label: "Connect", icon: "plug" },
        ]),
    { kind: "button", nodeId: "test", label: "Test connection" },
    { kind: "button", nodeId: "refresh", label: "Refresh" },
  ];
}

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
