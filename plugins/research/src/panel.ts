import type { Configuration } from "./config.ts";
import type { Phase, Progress, Result } from "./engine.ts";
import type { Stop, SubState } from "./report.ts";
import { clip } from "sypi/sdk/host";
import { IDLE } from "./declarations.ts";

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
  readonly question: string | undefined;
  readonly progress: Progress | undefined;
  readonly running: boolean;
  readonly elapsedMs: number;
  /** The finished report. */
  readonly report: Pick<Result, "consolidated" | "summary"> | undefined;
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
function copy(body: string, label: string): Node[] {
  const nodeId = `client:copy:${body}`;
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
  const sources = input.report?.consolidated.sources.length;
  if (sources !== undefined)
    items.push({ label: `${sources} source${sources === 1 ? "" : "s"}`, tone: "neutral" });
  if (progress.stop) items.push({ label: STOPPED[progress.stop], tone: "warning" });
  return { kind: "badges", nodeId: "status", items };
}

const group = (nodeId: string, label: string, children: Node[]): Node => ({
  kind: "group",
  nodeId,
  label,
  children,
});

/**
 * The finished report as cards: summary, the sources table (the part worth the most in a short panel),
 * one card per finding and what was not answered. `panelChars` bounds all the prose together; findings
 * that no longer fit are counted, not drawn.
 */
function reportGroup(input: PanelInput, report: NonNullable<PanelInput["report"]>): Node {
  const { config } = input;
  let left = config.panelChars;
  const prose = (body: string) => {
    const shown = clip(body, Math.max(left, 1));
    left -= shown.length;
    return shown;
  };
  const { sections, sources } = report.consolidated;
  const parts: Node[] = [];
  if (report.summary)
    parts.push(group("summary", "Summary", [text("summary-text", prose(report.summary))]));
  if (sources.length > 0)
    parts.push(
      group("sources-group", `Sources (${sources.length})`, [
        {
          kind: "table",
          nodeId: "sources",
          columns: [
            { label: "#", align: "right" },
            { label: "Source", align: "left" },
            { label: "Site", align: "left" },
          ],
          rows: sources
            .slice(0, config.sourcesShown)
            .map((source) => [
              String(source.n),
              clip(source.title || source.url, 160),
              host(source.url),
            ]),
        },
      ]),
    );
  if (input.savedPath) parts.push(...copy(input.savedPath, "Copy report path"));
  const findings: Node[] = [];
  for (const [at, section] of sections.entries()) {
    if (left <= 0) break;
    findings.push(
      group(`finding:${at + 1}`, clip(`${at + 1}. ${section.question}`, 120), [
        text(`finding-text:${at + 1}`, prose(section.answer)),
      ]),
    );
  }
  const cut = sections.length - findings.length;
  if (sections.length === 0) findings.push(text("findings-none", "No sub-question was answered."));
  if (cut > 0)
    findings.push(
      text("findings-cut", `${cut} more finding${cut === 1 ? "" : "s"} in the saved report.`),
    );
  parts.push(group("findings", "Findings", findings));
  const open = (input.progress?.subs ?? []).filter((sub) => sub.state !== "done");
  if (open.length > 0)
    parts.push(
      group(
        "unanswered",
        "Not answered",
        open.map((sub) =>
          text(`open:${sub.id}`, `${sub.question}${sub.note ? ` (${sub.note})` : ""}`),
        ),
      ),
    );
  return group("report", "Report", parts);
}

export function panelChildren(input: PanelInput): Node[] {
  const { config, progress, report } = input;
  const nodes: Node[] = [];
  if (input.notice !== "") nodes.push(text("notice", input.notice));
  const badges = statusBadges(input);
  if (badges) nodes.push(badges);
  if (input.question !== undefined) nodes.push(text("question", `Question: ${input.question}`));
  // A finished report leads: the panel is short, and the bars have said their part by then.
  if (report) nodes.push(reportGroup(input, report));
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
            `${sub.id}. ${sub.question} (${sub.round > 1 ? "follow-up, " : ""}${WORD[sub.state]}${sub.note ? `: ${sub.note}` : ""})`,
            180,
          ),
          value: VALUE[sub.state],
          max: 2,
        }),
      ),
    });
  if (input.running) nodes.push({ kind: "button", nodeId: "stop", label: "Stop research" });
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
        ...copy(entry.path, `Copy path ${at + 1}`),
      ]),
    });
  // A panel with only its button says nothing: tell the person what to do.
  if (nodes.length === 0) nodes.push(text("idle", IDLE));
  nodes.push({ kind: "button", nodeId: "refresh", label: "Refresh" });
  return nodes;
}
