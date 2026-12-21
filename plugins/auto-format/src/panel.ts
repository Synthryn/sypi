import { randomUUID } from "node:crypto";
import type {
  ContributionDelivery,
  ContributionDescriptor,
} from "@synthryn/sypi/sdk/contributions";
import type { PluginHostScope } from "@synthryn/sypi/sdk/host";
import { fit, lineOf, summaryLine } from "./report.ts";
import type { Host } from "./host.ts";
import type { Run } from "./session.ts";

export const IDLE = "Use /format to format the files the agent changed in this session.";

interface TextNode {
  readonly kind: "text";
  readonly nodeId: string;
  readonly text: string;
}
interface GroupNode {
  readonly kind: "group";
  readonly nodeId: string;
  readonly label: string;
  readonly children: readonly (TextNode | GroupNode)[];
}
const textNode = (nodeId: string, text: string): TextNode => ({ kind: "text", nodeId, text });
const root = (children: readonly (TextNode | GroupNode)[]): GroupNode => ({
  kind: "group",
  nodeId: "panel",
  label: "Auto-format",
  children,
});

export const viewDeclaration: ContributionDescriptor = {
  kind: "view",
  contributionId: "format-view",
  viewId: "format",
  actionHandler: null,
  placement: { surface: "session-panel", position: 0 },
  requiredInteractions: ["group", "text"],
  fallback: { kind: "text", text: IDLE },
  root: root([textNode("status", IDLE)]),
};

const MAX_TEXT = 12_000;
const clock = (at: number) => new Date(at).toISOString().slice(11, 19);

/** The panel: the newest run's summary, files and diff, then one line for each earlier run. */
export function nodes(history: readonly Run[], note: string): (TextNode | GroupNode)[] {
  const [latest, ...earlier] = history;
  if (!latest) return [textNode("status", note === "" ? IDLE : note)];
  const children: (TextNode | GroupNode)[] = [
    textNode(
      "status",
      `${latest.report.results.some((r) => r.status === "failed") ? "⚠" : "✓"} ${summaryLine(latest.report)}`,
    ),
  ];
  if (note !== "") children.push(textNode("note", note));
  children.push({
    kind: "group",
    nodeId: "files",
    label: "Files",
    children: latest.report.results.map((r, at) => textNode(`file-${at}`, lineOf(r))),
  });
  const diff = latest.report.results.map((r) => r.diff).join("");
  if (diff !== "")
    children.push({
      kind: "group",
      nodeId: "diff",
      label: "Formatter changes",
      children: [textNode("diff-text", fit(diff, MAX_TEXT))],
    });
  if (earlier.length > 0)
    children.push({
      kind: "group",
      nodeId: "earlier",
      label: "Earlier runs",
      children: earlier.map((run, at) =>
        textNode(`run-${at}`, `${clock(run.report.at)} ${run.trigger}: ${summaryLine(run.report)}`),
      ),
    });
  return children;
}

/** Publishes the panel of one operation; a later publish of the same operation updates it. */
export class Panel {
  private readonly revisions = new Map<string, string>();
  constructor(
    private readonly host: Host,
    private readonly view: { registrationId: string; revision: string },
  ) {}

  async show(occurrenceId: string, scope: PluginHostScope, history: readonly Run[], notice = "") {
    const children = nodes(history, notice);
    const status = children[0]?.kind === "text" ? children[0].text : IDLE;
    const delivery: ContributionDelivery = {
      kind: "panel",
      view: {
        target: {
          identity: {
            runtimeId: scope.runtimeId,
            historyId: scope.historyId,
            sessionId: scope.sessionId,
          },
          operationId: scope.operationId,
        },
        execution: {
          profileId: scope.profileId,
          runId: scope.runId,
          generation: scope.generation,
          configRevision: scope.configRevision,
        },
        scope: {
          pluginId: this.host.instance.package.id,
          pluginGeneration: this.host.instance.generation,
          viewId: "format",
          viewRevision: randomUUID(),
        },
        requiredInteractions: ["group", "text"],
        fallback: { kind: "text", text: status },
        root: root(children),
      },
    };
    const key = JSON.stringify([scope.operationId, scope.runId]);
    const result = (await this.host.effect(occurrenceId, {
      kind: "presentation.publish",
      registrationId: this.view.registrationId,
      expectedRevision: this.revisions.get(key) ?? this.view.revision,
      delivery,
    })) as { revision?: unknown } | null;
    if (typeof result?.revision !== "string") throw new Error("Invalid presentation response");
    this.revisions.set(key, result.revision);
  }
}
