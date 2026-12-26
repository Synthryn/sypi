import { randomUUID } from "node:crypto";
import type {
  ContributionDelivery,
  ContributionDescriptor,
} from "@synthryn/sypi/sdk/contributions";
import { plural, type PluginHostScope } from "@synthryn/sypi/sdk/host";
import { grantOf, type Hook, type Settings } from "./config.ts";
import type { Grants } from "./grants.ts";
import type { RunInfo, SessionState } from "./engine.ts";
import type { Host } from "./host.ts";

const VIEW = "shell-hooks";
const IDLE = "Use /hooks to see your shell hooks and how their last runs ended.";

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
  label: "Shell hooks",
  children,
});

export const viewDeclaration: ContributionDescriptor = {
  kind: "view",
  contributionId: "hooks-view",
  viewId: VIEW,
  actionHandler: null,
  placement: { surface: "session-panel", position: 0 },
  requiredInteractions: ["group", "text"],
  fallback: { kind: "text", text: IDLE },
  root: root([text("status", IDLE)]),
};

const SEGMENT = "shell-hooks-status";

/** The status line segment a status hook feeds; empty until a hook prints something. */
export const segmentDeclaration: ContributionDescriptor = {
  kind: "view",
  contributionId: "hooks-status-view",
  viewId: SEGMENT,
  actionHandler: null,
  placement: { surface: "running-work", position: 0 },
  requiredInteractions: ["text"],
  fallback: { kind: "text", text: "Shell hooks" },
  root: { kind: "text", nodeId: "segment", text: "" },
  pressCommand: "hooks",
};

const when = (at: number) => {
  const seconds = Math.max(0, Math.round((Date.now() - at) / 1000));
  return seconds < 90 ? `${seconds} s ago` : `${Math.round(seconds / 60)} min ago`;
};

/** One hook as the panel tells it: what triggers it, whether it may run, how it last ended. */
function describe(hook: Hook, last: RunInfo | undefined, granted: boolean): string {
  const trigger = `${hook.event}${hook.matcher.length > 0 ? ` ${hook.matcher.join(", ")}` : ""}`;
  const mark = !hook.enabled ? "○" : granted ? "●" : "⚠";
  const state = !hook.enabled
    ? "disabled"
    : granted
      ? last
        ? `${last.status} · ${last.note} · ${(last.ms / 1000).toFixed(1)} s · ${when(last.at)} · ${plural(last.runs, "run")}`
        : "not run yet"
      : `not granted: to allow exactly this command, type /hooks grant ${hook.id} ${grantOf(hook)}`;
  return `${mark} ${hook.id} · ${trigger}\n${hook.command.join(" ")}\n${state}`;
}

function nodes(
  config: Settings | undefined,
  state: SessionState,
  status: string,
  granted: (hook: Hook) => boolean,
) {
  const children: (TextNode | GroupNode)[] = [text("status", status)];
  if (config?.hooks.length === 0)
    children.push(
      text(
        "hooks-empty",
        "No hooks yet. Add one in Settings > Plugins tab > Package settings > Shell hooks settings: each runs a shell command on an event once you grant it.",
      ),
    );
  else if (config)
    children.push({
      kind: "group",
      nodeId: "hooks",
      label: "Hooks",
      children: config.hooks.map((hook, index) =>
        text(`hook-${index}`, describe(hook, state.last[hook.id], granted(hook))),
      ),
    });
  return children;
}

/** Publishes the hooks and their last runs as the session panel; a later publish of the same operation updates it. */
export class Panel {
  private readonly revisions = new Map<string, string>();
  private readonly segments = new Map<string, string>();
  constructor(
    private readonly host: Host,
    private readonly view: { registrationId: string; revision: string },
    private readonly segment: { registrationId: string; revision: string },
    private readonly grants: Pick<Grants, "has">,
  ) {}

  /** Publishes the status line segment; empty text clears it. */
  async showSegment(occurrenceId: string, scope: PluginHostScope, body: string) {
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
          viewId: SEGMENT,
          viewRevision: randomUUID(),
        },
        requiredInteractions: ["text"],
        fallback: { kind: "text", text: body || "Shell hooks" },
        root: { kind: "text", nodeId: "segment", text: body },
      },
    };
    const result = (await this.host.effect(occurrenceId, {
      kind: "presentation.publish",
      registrationId: this.segment.registrationId,
      expectedRevision: this.segments.get(key) ?? this.segment.revision,
      delivery,
    })) as { revision?: unknown } | null;
    if (typeof result?.revision !== "string") throw new Error("Invalid presentation response");
    this.segments.set(key, result.revision);
  }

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
        root: root(nodes(config, state, status, (hook) => this.grants.has(grantOf(hook)))),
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
