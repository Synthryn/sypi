import { badgesNode, codeNode, tableNode, type Drawn, type Node, type Tone } from "./nodes.ts";
import type { Configuration } from "./config.ts";
import { requestText, responseText } from "./log.ts";
import type { Logged } from "./server.ts";
import { clip } from "@synthryn/sypi/sdk/host";

export interface View {
  readonly config: Configuration;
  readonly running: boolean;
  readonly url: string | undefined;
  readonly spec: string;
  readonly routes: number;
  readonly notice: string;
  /** Newest last, as the server keeps it. */
  readonly log: readonly Logged[];
  readonly selected: number | undefined;
  readonly overrides: { file: string; count: number; error: string };
}

const text = (nodeId: string, value: string): Node => ({ kind: "text", nodeId, text: value });
const button = (nodeId: string, label: string): Node => ({ kind: "button", nodeId, label });
const ID_BYTES = 240;

/** The tone of a status: success, redirect, client error, server error. */
export const toneOf = (status: number): Tone =>
  status < 300 ? "success" : status < 400 ? "info" : status < 500 ? "warning" : "danger";

function detail(entry: Logged, config: Configuration, drawn: Drawn): Node {
  const chips: { label: string; tone: Tone }[] = [
    { label: entry.method, tone: "info" },
    { label: String(entry.status), tone: toneOf(entry.status) },
    { label: `${entry.ms} ms`, tone: "neutral" },
    ...(entry.route === "" ? [] : [{ label: entry.route, tone: "neutral" as Tone }]),
    ...(entry.injected ? [{ label: "injected error", tone: "danger" as Tone }] : []),
  ];
  return {
    kind: "group",
    nodeId: "detail",
    label: `Request #${entry.id}`,
    children: [
      badgesNode("detail-chips", chips, drawn),
      {
        kind: "group",
        nodeId: "detail-request",
        label: "Request",
        children: [
          codeNode("detail-request-text", "http", requestText(entry, config.bodyChars), drawn),
        ],
      },
      {
        kind: "group",
        nodeId: "detail-response",
        label: "Response",
        children: [
          codeNode("detail-response-text", "http", responseText(entry, config.bodyChars), drawn),
        ],
      },
    ],
  };
}

export function panelChildren(view: View, drawn: Drawn): Node[] {
  const { config } = view;
  const out: Node[] = [];
  out.push(
    badgesNode(
      "status",
      [
        { label: view.running ? "Running" : "Stopped", tone: view.running ? "success" : "neutral" },
        ...(view.url === undefined ? [] : [{ label: view.url, tone: "info" as Tone }]),
        ...(view.spec === "" ? [] : [{ label: view.spec, tone: "neutral" as Tone }]),
        { label: `${view.routes} routes`, tone: "neutral" },
        { label: `${view.log.length} requests`, tone: "neutral" },
      ],
      drawn,
    ),
  );
  if (view.notice !== "") out.push(text("notice", view.notice));
  out.push(button(view.running ? "stop" : "start", view.running ? "Stop mock" : "Start mock"));
  if (view.running) out.push(button("restart", "Restart"));
  out.push(button("refresh", "Refresh"));
  if (view.log.length > 0) out.push(button("clear", "Clear log"));
  const copy = `client:copy:${view.url}`;
  if (view.url !== undefined && Buffer.byteLength(copy) <= ID_BYTES)
    out.push(button(copy, "Copy URL"));
  out.push(
    text(
      "behaviour",
      `Answers from ${config.examples === "spec" ? "the spec's examples, then its schemas" : "the schemas"} (seed ${config.seed}); latency ${config.latencyMs}+${config.jitterMs} ms; ${config.errorRate}% errors as ${config.errorStatus}; ${config.host}.`,
    ),
  );
  const { overrides } = view;
  out.push(
    text(
      "overrides",
      overrides.error === ""
        ? `Overrides: ${overrides.file} (${overrides.count} route${overrides.count === 1 ? "" : "s"}).`
        : `Overrides: ${overrides.file} is not used: ${overrides.error}`,
    ),
  );
  const shown = view.log.slice(-config.panelRows).toReversed();
  if (shown.length === 0)
    out.push(text("none", view.running ? "No requests yet." : "Nothing served yet."));
  else {
    out.push(
      tableNode(
        "requests",
        ["#", "time", "method", "path", "status", "ms"],
        shown.map((entry) => [
          String(entry.id),
          new Date(entry.at).toISOString().slice(11, 19),
          entry.method,
          entry.path,
          String(entry.status),
          String(entry.ms),
        ]),
        drawn,
        120,
      ),
      {
        kind: "choice",
        nodeId: "request",
        label: "Look at a request",
        options: shown.map((entry) => ({
          id: String(entry.id),
          label: clip(`#${entry.id} ${entry.method} ${entry.path} ${entry.status}`, 100),
        })),
        selectedId: shown.some((entry) => entry.id === view.selected)
          ? String(view.selected)
          : null,
      },
    );
    const chosen = shown.find((entry) => entry.id === view.selected);
    if (chosen) out.push(detail(chosen, config, drawn));
  }
  return out;
}
