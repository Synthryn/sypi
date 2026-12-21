import { randomUUID } from "node:crypto";
import type {
  ContributionDelivery,
  ContributionDescriptor,
} from "@synthryn/sypi/sdk/contributions";
import type { PluginHostScope } from "@synthryn/sypi/sdk/host";
import type { SessionState } from "./engine.ts";
import type { Host } from "./host.ts";
import type { Rule, Settings } from "./rules.ts";

export const VIEW = "stream-rules";
const IDLE = "Use /rules to see the stream rules and how often each fired.";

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
const text = (nodeId: string, body: string): TextNode => ({ kind: "text", nodeId, text: body });
const root = (children: readonly (TextNode | GroupNode)[]): GroupNode => ({
  kind: "group",
  nodeId: "panel",
  label: "Stream rules",
  children,
});

export const viewDeclaration: ContributionDescriptor = {
  kind: "view",
  contributionId: "rules-view",
  viewId: VIEW,
  actionHandler: null,
  placement: { surface: "session-panel", position: 0 },
  requiredInteractions: ["group", "text"],
  fallback: { kind: "text", text: IDLE },
  root: root([text("status", IDLE)]),
};

/** The rule in the words the user would write it. */
export function describe(rule: Rule): string {
  const parts = [
    rule.watch === "text"
      ? "reply"
      : `call${rule.tools.length > 0 ? ` ${rule.tools.join("/")}` : ""}`,
    ...(rule.paths.length > 0 ? [`in ${rule.paths.join(", ")}`] : []),
    ...(rule.outside.length > 0 ? [`outside ${rule.outside.join(", ")}`] : []),
    ...(rule.pattern === undefined ? [] : [`/${rule.pattern}/`]),
  ];
  return `${parts.join(" ")} → ${rule.action}`;
}

const times = (count: number) => `${count} hit${count === 1 ? "" : "s"}`;

export function nodes(config: Settings | undefined, state: SessionState, status: string) {
  const children: (TextNode | GroupNode)[] = [text("status", status)];
  if (config) {
    children.push({
      kind: "group",
      nodeId: "rules",
      label: "Rules",
      children: config.rules.map((rule, index) =>
        text(
          `rule-${index}`,
          `${rule.enabled ? "●" : "○"} ${rule.id} · ${times(state.hits[rule.id] ?? 0)}\n${rule.description ?? describe(rule)}`,
        ),
      ),
    });
  }
  if (state.stopped !== undefined) children.push(text("stopped", `⚠ Stopped\n${state.stopped}`));
  if (state.recent.length > 0)
    children.push({
      kind: "group",
      nodeId: "recent",
      label: "Recent hits",
      children: state.recent
        .toReversed()
        .map((hit, index) => text(`hit-${index}`, `${hit.rule} → ${hit.action}: ${hit.what}`)),
    });
  return children;
}

/** Publishes the rules and their hits as the session panel; a later publish of the same operation updates it. */
export class Panel {
  private readonly revisions = new Map<string, string>();
  constructor(
    private readonly host: Host,
    private readonly view: { registrationId: string; revision: string },
  ) {}

  async show(
    occurrenceId: string,
    scope: PluginHostScope,
    config: Settings | undefined,
    state: SessionState,
    status: string,
  ) {
    // One panel per operation: hooks of a run and the command share the revision chain of their key.
    const key = JSON.stringify([scope.operationId, scope.runId]);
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
          viewId: VIEW,
          viewRevision: randomUUID(),
        },
        requiredInteractions: ["group", "text"],
        fallback: { kind: "text", text: status },
        root: root(nodes(config, state, status)),
      },
    };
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
