import type { Configuration } from "./config.ts";
import type { Phase, Progress } from "./engine.ts";
import type { Stop, SubState } from "./report.ts";
import type { Source } from "./sources.ts";

type Tone = "neutral" | "info" | "success" | "warning" | "danger";
export type Node =
  | { kind: "text"; nodeId: string; text: string }
  | { kind: "button"; nodeId: string; label: string }
  | { kind: "progress"; nodeId: string; label: string; value: number; max: number }
  | { kind: "badges"; nodeId: string; items: { label: string; tone: Tone }[] }
  | {
      kind: "table";
      nodeId: string;
      columns: { label: string; align: "left" | "right" | "center" }[];
      rows: string[][];
    }
  | { kind: "group"; nodeId: string; label: string; children: Node[] };

export type Kind = Node["kind"];
/** The interaction kinds a tree uses; the host requires a view to declare exactly these. */
export function interactionsOf(nodes: readonly Node[]): Kind[] {
  const kinds = new Set<Kind>(["group"]);
  const walk = (list: readonly Node[]) => {
    for (const node of list) {
      kinds.add(node.kind);
      if (node.kind === "group") walk(node.children);
    }
  };
  walk(nodes);
  return [...kinds];
}

export interface Saved {
  readonly name: string;
  readonly path: string;
}
export interface PanelInput {
  readonly config: Configuration;
  /** A question the person armed with /research that the agent has not started on. */
  readonly armed: string | undefined;
  readonly question: string | undefined;
  readonly progress: Progress | undefined;
  readonly running: boolean;
  readonly elapsedMs: number;
  /** The finished report. */
  readonly report: { readonly markdown: string; readonly sources: readonly Source[] } | undefined;
  readonly savedPath: string | undefined;
  readonly saved: readonly Saved[];
  readonly notice: string;
}

/** Node ids are limited to 256 bytes; a button that cannot be named is left out. */
const ID_BYTES = 240;
const WORD: Readonly<Record<SubState, string>> = {
  queued: "queued",
  running: "researching",
  done: "done",
  failed: "failed",
  skipped: "not run",
};
const VALUE: Readonly<Record<SubState, number>> = {
  queued: 0,
  running: 1,
  done: 2,
  failed: 2,
  skipped: 0,
};
const PHASE: Readonly<Record<Phase, string>> = {
  planning: "planning",
  researching: "researching",
  writing: "writing the report",
  done: "finished",
};
const STOPPED: Readonly<Record<Stop, string>> = {
  budget: "time budget reached",
  cancelled: "stopped",
  "no-web": "no web tools",
  limit: "child limit reached",
};

const text = (nodeId: string, body: string): Node => ({ kind: "text", nodeId, text: body });
const clip = (body: string, size: number) =>
  body.length > size ? `${body.slice(0, size - 1)}…` : body;
const seconds = (ms: number) => {
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`;
};
const host = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./u, "");
  } catch {
    return "";
  }
};
function intent(verb: "copy" | "insert", body: string, label: string): Node[] {
  const nodeId = `client:${verb}:${body}`;
  return Buffer.byteLength(nodeId, "utf8") > ID_BYTES ? [] : [{ kind: "button", nodeId, label }];
}

function statusBadges(input: PanelInput): Node | undefined {
  const { progress } = input;
  if (!progress) return undefined;
  const answered = progress.subs.filter((sub) => sub.state === "done").length;
  const items: { label: string; tone: Tone }[] = [
    {
      label: PHASE[progress.phase],
      tone: progress.phase === "done" ? (progress.stop ? "warning" : "success") : "info",
    },
    { label: `${answered}/${progress.subs.length} answered`, tone: "neutral" },
    { label: seconds(input.elapsedMs), tone: "neutral" },
  ];
  const sources = input.report?.sources.length;
  if (sources !== undefined)
    items.push({ label: `${sources} source${sources === 1 ? "" : "s"}`, tone: "neutral" });
  if (progress.stop) items.push({ label: STOPPED[progress.stop], tone: "warning" });
  return { kind: "badges", nodeId: "status", items };
}

export function panelChildren(input: PanelInput): Node[] {
  const { config, progress, report } = input;
  const nodes: Node[] = [];
  if (input.notice !== "") nodes.push(text("notice", input.notice));
  if (input.armed !== undefined)
    nodes.push(
      text(
        "armed",
        `Ready to research: ${input.armed}\nThe agent starts it on your next message (and you can stop it from the Jobs tray).`,
      ),
      ...intent("insert", config.startText, "Start"),
      { kind: "button", nodeId: "disarm", label: "Cancel" },
    );
  const badges = statusBadges(input);
  if (badges) nodes.push(badges);
  if (input.question !== undefined) nodes.push(text("question", `Question: ${input.question}`));
  if (progress && progress.subs.length > 0)
    nodes.push({
      kind: "group",
      nodeId: "progress",
      label: "Sub-questions",
      children: progress.subs.slice(0, 30).map(
        (sub): Node => ({
          kind: "progress",
          nodeId: `sub:${sub.id}`,
          label: clip(
            `${sub.id}. ${sub.question} (${WORD[sub.state]}${sub.note ? `: ${sub.note}` : ""})`,
            180,
          ),
          value: VALUE[sub.state],
          max: 2,
        }),
      ),
    });
  if (input.running) nodes.push({ kind: "button", nodeId: "stop", label: "Stop research" });
  if (report) {
    nodes.push({
      kind: "group",
      nodeId: "report",
      label: "Report",
      children: [
        text("report-text", clip(report.markdown, config.panelChars)),
        ...(report.sources.length === 0
          ? []
          : ([
              {
                kind: "table",
                nodeId: "sources",
                columns: [
                  { label: "#", align: "right" },
                  { label: "Source", align: "left" },
                  { label: "Site", align: "left" },
                ],
                rows: report.sources
                  .slice(0, config.sourcesShown)
                  .map((source) => [
                    String(source.n),
                    clip(source.title || source.url, 160),
                    host(source.url),
                  ]),
              },
            ] satisfies Node[])),
        ...(input.savedPath ? intent("copy", input.savedPath, "Copy report path") : []),
      ],
    });
  }
  const older = input.saved
    .filter((entry) => entry.path !== input.savedPath)
    .slice(0, config.reportsShown);
  if (older.length > 0)
    nodes.push({
      kind: "group",
      nodeId: "saved",
      label: "Saved reports",
      children: older.flatMap((entry, at) => [
        text(`saved:${at}`, entry.name),
        ...intent("copy", entry.path, `Copy path ${at + 1}`),
      ]),
    });
  nodes.push({ kind: "button", nodeId: "refresh", label: "Refresh" });
  return nodes;
}
