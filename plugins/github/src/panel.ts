import { randomUUID } from "node:crypto";
import type { ContributionDelivery } from "sypi/sdk/contributions";
import { type PluginHostInstance, type PluginHostScope, clipLine } from "sypi/sdk/host";
import type { Node } from "./cards.ts";
import { SETUP, type Configuration } from "./config.ts";
import { IDLE, root } from "./declarations.ts";
import { GithubError } from "./http.ts";
import { record } from "./models.ts";
import type { Request } from "./network.ts";
import type { Staged } from "./writes.ts";

export interface WriteOutcome {
  readonly status: "posted" | "discarded" | "failed" | "expired";
  readonly message: string;
}
export interface Pending extends Staged {
  readonly config: Configuration;
  readonly mode: "gh" | "token";
  /** Settles the waiting tool call once the user chose. */
  readonly decide: (outcome: WriteOutcome) => void;
}
export interface Context {
  /** Publishes one at a time: each needs the revision the previous one produced. */
  queue: Promise<unknown>;
  viewRevision: string;
  status: string;
  cards: Node[];
  /** A button that puts text in the message box (an intent node). */
  intent?: Node | undefined;
  pending: Map<string, Pending>;
}

/** Draws the status line, the cards and every waiting approval into the session panel. */
export async function publishPanel(
  call: Request,
  instance: PluginHostInstance,
  view: { registrationId: string },
  occurrenceId: string,
  scope: PluginHostScope,
  context: Context,
): Promise<void> {
  const pending = [...context.pending.entries()];
  const children: Node[] = [
    ...(context.status === ""
      ? []
      : [{ kind: "text" as const, nodeId: "status", text: context.status }]),
    ...(context.status === SETUP
      ? [{ kind: "button" as const, nodeId: "client:connect:git", label: "Connect", icon: "plug" }]
      : []),
    ...context.cards,
    ...(context.intent ? [context.intent] : []),
    ...pending.map(
      ([id, entry]): Node => ({
        kind: "group",
        nodeId: `write-${id}`,
        label: `Approve: ${clipLine(entry.action, 200)}`,
        children: [
          { kind: "text", nodeId: `write-${id}-target`, text: entry.target },
          { kind: "text", nodeId: `write-${id}-preview`, text: entry.preview },
          {
            kind: "button",
            nodeId: `approve-${id}`,
            label: entry.steps.every((step) => step.kind === "checkout") ? "Run" : "Post",
          },
          { kind: "button", nodeId: `discard-${id}`, label: "Discard" },
        ],
      }),
    ),
  ];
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
        pluginId: instance.package.id,
        pluginGeneration: instance.generation,
        viewId: "github",
        viewRevision: randomUUID(),
      },
      requiredInteractions:
        pending.length > 0 || context.status === SETUP || context.intent
          ? ["group", "text", "button"]
          : ["group", "text"],
      fallback: { kind: "text", text: context.status || IDLE },
      root: { ...root, children },
    },
  };
  const admitted = await call("host.effect.admit", {
    instanceId: instance.instanceId,
    occurrenceId,
    remainingMs: 5000,
    effect: {
      kind: "presentation.publish",
      registrationId: view.registrationId,
      expectedRevision: context.viewRevision,
      delivery,
    },
  });
  const result = await call("host.effect.execute", {
    instanceId: instance.instanceId,
    occurrenceId,
    actionId: admitted.actionId,
    actionRevision: admitted.actionRevision,
    remainingMs: admitted.remainingMs,
  });
  if (result.status !== "completed")
    throw new GithubError(`presentation.publish: ${result.status}`);
  const revision = record(result.value)["revision"];
  if (typeof revision !== "string") throw new Error("Invalid presentation response");
  context.viewRevision = revision;
}
