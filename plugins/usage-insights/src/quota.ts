import { randomUUID } from "node:crypto";
import type { PluginHostScope } from "@synthryn/sypi/sdk/host";
import type { Configuration } from "./config.ts";
import { tokens } from "./format.ts";
import type { Host } from "./host.ts";
import { dayKey, type Store } from "./store.ts";

export const QUOTA_VIEW = "quota";

type Tone = "neutral" | "warning" | "danger";
export interface QuotaStatus {
  readonly text: string;
  readonly tone: Tone;
}

/** Today's tokens (input and output, every project and model) against `dailyTokenLimit`; nothing with no limit set. */
export function quotaStatus(
  store: Store,
  config: Configuration,
  now: number,
): QuotaStatus | undefined {
  if (config.dailyTokenLimit === 0) return undefined;
  let used = 0;
  for (const bucket of Object.values(store.days[dayKey(now, config.utc)] ?? {}))
    for (const req of Object.values(bucket.req)) used += req.input + req.output;
  const share = Math.round((used / config.dailyTokenLimit) * 100);
  return {
    text: `quota ${share}% (${tokens(used)}/${tokens(config.dailyTokenLimit)})`,
    tone: share >= 100 ? "danger" : share >= 80 ? "warning" : "neutral",
  };
}

/**
 * Publishes the quota as a view on the host's status surface (`running-work`); empty text hides it.
 * Each session keeps its own latest text, and only a change is published.
 */
export class Quota {
  private readonly shown = new Map<string, string>();
  private readonly revisions = new Map<string, string>();
  private queue: Promise<unknown> = Promise.resolve();
  constructor(
    private readonly host: Host,
    private readonly view: { registrationId: string; revision: string },
    private readonly store: Store,
    /** Whether the client draws `badges`; without them a tone cannot show and the text goes plain. */
    private readonly badges: boolean,
    private readonly now: () => number = Date.now,
  ) {}

  /** Recomputes the quota for the session and publishes it when it changed. */
  show(occurrenceId: string, scope: PluginHostScope, config: Configuration): Promise<void> {
    const run = this.queue.then(() => this.publish(occurrenceId, scope, config));
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async publish(occurrenceId: string, scope: PluginHostScope, config: Configuration) {
    const next = quotaStatus(this.store, config, this.now());
    const text = next?.text ?? "";
    const tone = next?.tone ?? "neutral";
    const key = text === "" ? "" : `${tone}|${text}`;
    if ((this.shown.get(scope.sessionId) ?? "") === key) return;
    const plain = text === "" || tone === "neutral" || !this.badges;
    const revisionKey = JSON.stringify([scope.operationId, scope.runId]);
    const result = await this.host.effect(occurrenceId, {
      kind: "presentation.publish",
      registrationId: this.view.registrationId,
      expectedRevision: this.revisions.get(revisionKey) ?? this.view.revision,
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
            generation: scope.generation,
            configRevision: scope.configRevision,
          },
          scope: {
            pluginId: this.host.instance.package.id,
            pluginGeneration: this.host.instance.generation,
            viewId: QUOTA_VIEW,
            viewRevision: randomUUID(),
          },
          fallback: { kind: "text", text: text || "Quota" },
          ...(plain
            ? { requiredInteractions: ["text"], root: { kind: "text", nodeId: "quota", text } }
            : {
                requiredInteractions: ["badges"],
                root: { kind: "badges", nodeId: "quota", items: [{ label: text, tone }] },
              }),
        },
      },
    } as never);
    const { value } = result;
    const revision =
      typeof value === "object" && value !== null && "revision" in value
        ? value["revision"]
        : undefined;
    if (typeof revision !== "string") throw new Error("Invalid presentation response");
    this.revisions.set(revisionKey, revision);
    this.shown.set(scope.sessionId, key);
  }
}
