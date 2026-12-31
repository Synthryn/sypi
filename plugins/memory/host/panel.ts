import { randomUUID } from "node:crypto";
import type {
  PluginHostEffectSpec,
  PluginHostInstance,
  PluginHostJson,
  PluginHostScope,
} from "@synthryn/sypi/sdk/host";

export type Effect = (
  occurrenceId: string,
  effect: PluginHostEffectSpec,
  remainingMs?: number,
) => Promise<PluginHostJson>;
export interface TextNode {
  readonly kind: "text";
  readonly nodeId: string;
  readonly text: string;
}
export interface GroupNode {
  readonly kind: "group";
  readonly nodeId: string;
  readonly label: string;
  readonly children: readonly (TextNode | GroupNode)[];
}
/** A button of the memory panel; one that `approves` allows everything the panel says. */
export interface ButtonNode {
  readonly kind: "button";
  readonly nodeId: string;
  readonly label: string;
  readonly approves?: true;
}
export const textNode = (nodeId: string, text: string): TextNode => ({
  kind: "text",
  nodeId,
  text,
});

/** Publishes the memory session panel; a later publish of the same operation updates it. */
export class Publisher {
  private readonly revisions = new Map<string, string>();
  constructor(
    private readonly instance: PluginHostInstance,
    private readonly view: { registrationId: string; revision: string },
    private readonly effect: Effect,
  ) {}
  private key = (scope: PluginHostScope) => JSON.stringify([scope.operationId, scope.runId]);

  spec(
    scope: PluginHostScope,
    label: string,
    children: readonly (TextNode | GroupNode | ButtonNode)[],
    fallback: string,
  ): PluginHostEffectSpec {
    return {
      kind: "presentation.publish",
      registrationId: this.view.registrationId,
      expectedRevision: this.revisions.get(this.key(scope)) ?? this.view.revision,
      delivery: {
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
            generation: this.instance.generation,
            configRevision: scope.configRevision,
          },
          scope: {
            pluginId: this.instance.package.id,
            pluginGeneration: this.instance.generation,
            viewId: "memory",
            viewRevision: randomUUID(),
          },
          requiredInteractions: children.some(({ kind }) => kind === "button")
            ? ["group", "text", "button"]
            : ["group", "text"],
          fallback: { kind: "text", text: fallback },
          root: { kind: "group", nodeId: "memory", label, children },
        },
      },
    };
  }

  async publish(occurrenceId: string, scope: PluginHostScope, effect: PluginHostEffectSpec) {
    const published = await this.effect(occurrenceId, effect);
    if (
      !published ||
      typeof published !== "object" ||
      !("revision" in published) ||
      typeof published["revision"] !== "string"
    )
      throw new Error("Invalid presentation response");
    this.revisions.set(this.key(scope), published["revision"]);
  }

  show(occurrenceId: string, scope: PluginHostScope, label: string, lines: readonly string[]) {
    return this.publish(
      occurrenceId,
      scope,
      this.spec(
        scope,
        label,
        lines.map((text, index) => textNode(`line-${index}`, text)),
        lines[0] ?? label,
      ),
    );
  }
}
