import { bar, clip, duration, money, percent, tokens } from "./format.ts";
import { SPANS, type Filter, type Span, type Summary } from "./query.ts";
import type { Req } from "./store.ts";

export type Node =
  | { kind: "text"; nodeId: string; text: string }
  | { kind: "button"; nodeId: string; label: string }
  | {
      kind: "choice";
      nodeId: string;
      label: string;
      options: { id: string; label: string }[];
      selectedId: string | null;
    }
  | {
      kind: "badges";
      nodeId: string;
      items: { label: string; tone: "neutral" | "info" | "success" | "warning" | "danger" }[];
    }
  | { kind: "image"; nodeId: string; path: string; alt: string }
  | { kind: "group"; nodeId: string; label: string; children: Node[] };

/** Which of the optional node kinds the client draws; the others become plainer ones. */
export interface Drawn {
  readonly badges: boolean;
  readonly image: boolean;
}
/** The picture files of the charts; absent when pictures are off or not drawn. */
export interface Pictures {
  readonly tokens: string;
  readonly mix: string;
  readonly tools: string;
  readonly wait: string;
}
export interface PanelInput {
  readonly filter: Filter;
  readonly summary: Summary;
  readonly drawn: Drawn;
  readonly pictures: Pictures | undefined;
  readonly modelsShown: number;
  readonly notice: string;
}

const SPAN_LABEL: Readonly<Record<Span, string>> = {
  day: "Today",
  week: "7 days",
  month: "30 days",
  all: "All time",
};
const MAX_CHOICES = 24;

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

const text = (nodeId: string, body: string): Node => ({ kind: "text", nodeId, text: body });
const card = (nodeId: string, label: string, lines: readonly string[]): Node => ({
  kind: "group",
  nodeId,
  label,
  children: [text(`${nodeId}-text`, lines.join("\n"))],
});
const plural = (count: number, one: string, many = `${one}s`) =>
  `${count} ${count === 1 ? one : many}`;

function filters(input: PanelInput): Node {
  const { filter, summary } = input;
  const children: Node[] = [
    {
      kind: "choice",
      nodeId: "span",
      label: "Period",
      options: SPANS.map((id) => ({ id, label: SPAN_LABEL[id] })),
      selectedId: filter.span,
    },
  ];
  const pick = (
    nodeId: string,
    label: string,
    all: string,
    known: readonly string[],
    chosen: string,
  ) => {
    if (known.length < 2 && chosen === "") return;
    const listed = known.slice(0, MAX_CHOICES);
    children.push({
      kind: "choice",
      nodeId,
      label,
      options: [
        { id: "all", label: all },
        ...listed.map((name) => ({ id: `v:${name}`.slice(0, 200), label: clip(name, 80) })),
      ],
      selectedId:
        chosen === "" ? "all" : listed.includes(chosen) ? `v:${chosen}`.slice(0, 200) : null,
    });
  };
  pick("model", "Model", "All models", summary.knownModels, filter.model);
  pick("project", "Project", "All projects", summary.knownProjects, filter.project);
  return { kind: "group", nodeId: "filters", label: "Show", children };
}

function headline(input: PanelInput): Node {
  const { total, toolTotal, approvals } = input.summary;
  const items = [
    { label: plural(total.n, "request"), tone: "info" as const },
    { label: `${tokens(total.input + total.output)} tokens`, tone: "neutral" as const },
    {
      label: total.usd > 0 || total.unpriced === 0 ? money(total.usd) : "cost unknown",
      tone: "success" as const,
    },
    { label: plural(toolTotal.n, "tool call"), tone: "neutral" as const },
    ...(approvals.asked > 0
      ? [{ label: `${approvals.asked} asked`, tone: "warning" as const }]
      : []),
  ];
  return input.drawn.badges
    ? { kind: "badges", nodeId: "headline", items }
    : text("headline", items.map((item) => item.label).join(" - "));
}

function requests(total: Req): string[] {
  const speed =
    total.timed > 0
      ? `Speed: ${duration(total.ms / total.timed)} a request, slowest ${duration(total.slowest)}`
      : "Speed: not measured yet";
  const unpriced =
    total.unpriced > 0
      ? [`${plural(total.unpriced, "request")} had no price: set "prices" in the package settings.`]
      : [];
  return [
    `${tokens(total.input)} in, ${tokens(total.output)} out`,
    `Cache: ${percent(total.cacheRead, total.input)} of input read, ${tokens(total.cacheWrite)} written`,
    speed,
    total.failed + total.cancelled === 0
      ? "No failed or cancelled requests"
      : `${total.failed} failed, ${total.cancelled} cancelled`,
    ...unpriced,
  ];
}

function cards(input: PanelInput): Node[] {
  const s = input.summary;
  const hour = s.hours.reduce((best, count, at) => (count > (s.hours[best] ?? 0) ? at : best), 0);
  return [
    card("requests", "Model requests", requests(s.total)),
    card("tools", "Tool calls", [
      `${s.toolTotal.ok} ok, ${s.toolTotal.failed} failed, ${s.toolTotal.refused} refused`,
      `${duration(s.toolTotal.ms)} in tools, slowest ${duration(s.toolTotal.slowest)}`,
    ]),
    card("approvals", "Approvals", [
      `${s.approvals.asked} asked: ${s.approvals.allowed} allowed, ${s.approvals.denied} denied`,
      s.approvals.waited > 0
        ? `Answered in ${duration(s.approvals.waitMs / s.approvals.waited)} on average, longest ${duration(s.approvals.longest)}`
        : "No answer times yet",
    ]),
    card("work", "Work", [
      `${plural(s.runs, "turn")}${s.runs > 0 ? `, ${duration(s.runMs / s.runs)} each` : ""}`,
      `${plural(s.files, "file")} touched, ${plural(s.lines, "line")} written`,
      `${plural(s.compactions, "compaction")}, ${plural(s.children, "subagent run")}${s.childrenFailed > 0 ? ` (${s.childrenFailed} failed)` : ""}, ${s.blocked} blocked`,
    ]),
    card("habits", "Habits", [
      `${plural(s.sessions.n, "session")}${s.sessions.n > 0 ? `, ${duration(s.sessions.averageMs)} on average, longest ${duration(s.sessions.longestMs)}` : ""}`,
      `Streak: ${plural(s.streak.current, "day")} (best ${s.streak.longest}), ${plural(s.streak.activeDays, "active day")}`,
      s.hours.some((count) => count > 0)
        ? `Busiest hour: ${String(hour).padStart(2, "0")}:00`
        : "Busiest hour: not known yet",
    ]),
  ];
}

/** Text bars standing in for a picture. */
function textChart(nodeId: string, title: string, rows: readonly [string, number, string][]): Node {
  const top = Math.max(1, ...rows.map((row) => row[1]));
  const width = Math.min(24, Math.max(4, ...rows.map((row) => row[0].length)));
  return {
    kind: "group",
    nodeId,
    label: title,
    children: [
      text(
        `${nodeId}-text`,
        rows.length === 0
          ? "Nothing yet."
          : rows
              .map(
                ([label, value, note]) =>
                  `${clip(label, width).padEnd(width)} ${bar(value / top, 12)} ${note}`,
              )
              .join("\n"),
      ),
    ],
  };
}

function charts(input: PanelInput): Node[] {
  const { summary, pictures, drawn } = input;
  if (pictures && drawn.image)
    return [
      {
        kind: "image",
        nodeId: "chart-tokens",
        path: pictures.tokens,
        alt: "Tokens and cost per day",
      },
      { kind: "image", nodeId: "chart-mix", path: pictures.mix, alt: "Model mix" },
      { kind: "image", nodeId: "chart-tools", path: pictures.tools, alt: "Time in tools" },
      { kind: "image", nodeId: "chart-wait", path: pictures.wait, alt: "Approval wait" },
    ];
  const whole = summary.total.input + summary.total.output;
  return [
    textChart(
      "chart-tokens",
      "Tokens per day",
      summary.days
        .filter((day) => day.input + day.output > 0)
        .slice(-14)
        .map((day) => [
          day.day.slice(5),
          day.input + day.output,
          `${tokens(day.input + day.output)} ${money(day.usd)}`,
        ]),
    ),
    textChart(
      "chart-mix",
      "Model mix",
      summary.models
        .slice(0, input.modelsShown)
        .map(([name, req]) => [
          name,
          req.input + req.output,
          `${percent(req.input + req.output, whole)}`,
        ]),
    ),
    textChart(
      "chart-tools",
      "Time in tools",
      summary.tools
        .slice(0, input.modelsShown)
        .map(([name, tool]) => [name, tool.ms, `${tool.n} x ${duration(tool.ms)}`]),
    ),
    textChart(
      "chart-wait",
      "Approval wait",
      summary.days
        .filter((day) => day.waited > 0)
        .slice(-14)
        .map((day) => [
          day.day.slice(5),
          day.waitMs / day.waited,
          duration(day.waitMs / day.waited),
        ]),
    ),
  ];
}

export function panelChildren(input: PanelInput): Node[] {
  const empty = input.summary.total.n === 0 && input.summary.toolTotal.n === 0;
  return [
    ...(input.notice === "" ? [] : [text("notice", input.notice)]),
    headline(input),
    ...(empty
      ? [
          text(
            "empty",
            "Nothing recorded for this filter yet. Use SyPi for a while, then open this panel again.",
          ),
        ]
      : [
          { kind: "group" as const, nodeId: "charts", label: "Charts", children: charts(input) },
          ...cards(input),
        ]),
    filters(input),
    { kind: "button", nodeId: "refresh", label: "Refresh" },
    { kind: "button", nodeId: "export-csv", label: "Export CSV" },
    { kind: "button", nodeId: "export-json", label: "Export JSON" },
  ];
}
