import { randomUUID } from "node:crypto";
import {
  type PluginHostEffectSpec,
  type PluginHostInstance,
  type PluginHostMethodMap,
  type PluginHostScope,
  isRecord,
  toHostJson,
} from "@synthryn/sypi/sdk/host";
import { captureGoal, panelText, type Goal } from "./goal.ts";
import type { ContributionDelivery } from "@synthryn/sypi/sdk/contributions";

export type Request = <M extends keyof PluginHostMethodMap>(
  method: M,
  params: PluginHostMethodMap[M]["params"],
) => Promise<PluginHostMethodMap[M]["result"]>;

export type Severity = "info" | "warning" | "error";

/** What the engine needs from the host; tests supply an in-memory one. */
export interface Io {
  load(occurrenceId: string, scope: PluginHostScope): Promise<Goal | null>;
  save(occurrenceId: string, scope: PluginHostScope, goal: Goal | null): Promise<void>;
  /** `idle`: with no goal, show how to start one instead of withdrawing the panel. */
  publish(
    occurrenceId: string,
    scope: PluginHostScope,
    goal: Goal | null,
    idle?: boolean,
  ): Promise<void>;
  notice(
    occurrenceId: string,
    scope: PluginHostScope,
    severity: Severity,
    text: string,
  ): Promise<void>;
  /** The `guided` package setting: every new goal starts guided. */
  guided(occurrenceId: string): Promise<boolean>;
  /** The `continueUnattended` package setting: keep an active goal going in headless and scheduled runs. */
  continueUnattended(occurrenceId: string): Promise<boolean>;
  /** The `tokenBudget` package setting for a goal started without `--budget`; null: none. */
  defaultBudget(occurrenceId: string): Promise<number | null>;
}

const DEFAULT_BUDGET = 2_000_000;
export const NOTICE = "goal-notice";
export const VIEW = "goal-progress";
const IDLE =
  "No goal in this session yet.\nStart one with /goal <objective>, optionally --budget <tokens>.";

interface Registration {
  readonly registrationId: string;
  readonly revision: string;
}

const revisionOf = (value: unknown, what: string): string => {
  const revision = (value as { revision?: unknown } | null)?.revision;
  if (typeof revision !== "string") throw new Error(`${what} was not confirmed`);
  return revision;
};

/** The host-backed `Io`: one state key per session, compare-and-exchange writes, panel and notification publishing. */
export class HostIo implements Io {
  private readonly revisions = new Map<string, string | null>();
  private readonly published = new Map<string, string>();

  constructor(
    private readonly instance: PluginHostInstance,
    private readonly request: Request,
    private readonly registrations: { readonly view: Registration; readonly notice: Registration },
  ) {}

  private async effect(occurrenceId: string, effect: PluginHostEffectSpec): Promise<unknown> {
    const admitted = await this.request("host.effect.admit", {
      instanceId: this.instance.instanceId,
      occurrenceId,
      remainingMs: 5000,
      effect,
    });
    const result = await this.request("host.effect.execute", {
      instanceId: this.instance.instanceId,
      occurrenceId,
      actionId: admitted.actionId,
      actionRevision: admitted.actionRevision,
      remainingMs: admitted.remainingMs,
    });
    if (result.status !== "completed" || result.effects === "unknown")
      throw new Error(`${effect.kind}: ${result.status}; not retried`);
    return result.value;
  }

  async guided(occurrenceId: string): Promise<boolean> {
    return (await this.setting(occurrenceId, "guided")) === true;
  }

  async continueUnattended(occurrenceId: string): Promise<boolean> {
    return (await this.setting(occurrenceId, "continueUnattended")) === true;
  }

  async defaultBudget(occurrenceId: string): Promise<number | null> {
    const value = await this.setting(occurrenceId, "defaultBudget");
    if (value === 0) return null;
    return typeof value === "number" && Number.isSafeInteger(value) && value > 0
      ? value
      : DEFAULT_BUDGET;
  }

  private async setting(occurrenceId: string, id: string): Promise<unknown> {
    const read = await this.request("host.configuration.read", {
      instanceId: this.instance.instanceId,
      occurrenceId,
    });
    return isRecord(read.configuration) ? read.configuration[id] : undefined;
  }

  private key(scope: PluginHostScope): string {
    return `goal-v2-${scope.sessionId}`;
  }

  async load(occurrenceId: string, scope: PluginHostScope): Promise<Goal | null> {
    const state = await this.effect(occurrenceId, {
      kind: "state.read",
      key: this.key(scope),
    });
    if (!isRecord(state) || !("revision" in state)) throw new Error("Invalid goal state response");
    const revision = state["revision"];
    if (revision !== null && typeof revision !== "string")
      throw new Error("Invalid goal state response");
    this.revisions.set(scope.sessionId, revision);
    if (revision === null) return null;
    const value = state["value"];
    if (!isRecord(value) || value["v"] !== 1 || value["goal"] === undefined)
      throw new Error("Unknown goal record");
    return captureGoal(value["goal"]);
  }

  async save(occurrenceId: string, scope: PluginHostScope, goal: Goal | null): Promise<void> {
    const expected = this.revisions.get(scope.sessionId);
    if (expected === undefined) throw new Error("Goal was not loaded before saving");
    try {
      const result = await this.effect(occurrenceId, {
        kind: "state.compare-exchange",
        key: this.key(scope),
        expectedRevision: expected,
        value: toHostJson({ v: 1, goal }),
      });
      this.revisions.set(scope.sessionId, revisionOf(result, "Goal state"));
    } catch (error) {
      this.revisions.delete(scope.sessionId);
      throw error;
    }
  }

  private target(scope: PluginHostScope) {
    return {
      identity: {
        runtimeId: scope.runtimeId,
        historyId: scope.historyId,
        sessionId: scope.sessionId,
      },
      operationId: scope.operationId,
    };
  }

  private async deliver(
    occurrenceId: string,
    scope: PluginHostScope,
    registration: Registration,
    delivery: ContributionDelivery,
    slot: string,
  ) {
    const key = JSON.stringify([slot, scope.sessionId, scope.operationId, scope.runId]);
    const result = await this.effect(occurrenceId, {
      kind: "presentation.publish",
      registrationId: registration.registrationId,
      expectedRevision: this.published.get(key) ?? registration.revision,
      delivery,
    });
    this.published.set(key, revisionOf(result, "Goal view"));
  }

  async publish(
    occurrenceId: string,
    scope: PluginHostScope,
    goal: Goal | null,
    idle = false,
  ): Promise<void> {
    // No goal publishes empty text: the host shows nothing for it, and it withdraws a cleared goal's panel.
    const text = goal === null ? (idle ? IDLE : "") : panelText(goal, Date.now());
    await this.deliver(
      occurrenceId,
      scope,
      this.registrations.view,
      {
        kind: "panel",
        view: {
          target: this.target(scope),
          execution: {
            profileId: scope.profileId,
            runId: scope.runId,
            generation: this.instance.generation,
            configRevision: scope.configRevision,
          },
          scope: {
            pluginId: this.instance.package.id,
            pluginGeneration: this.instance.generation,
            viewId: VIEW,
            viewRevision: randomUUID(),
          },
          requiredInteractions: ["text"],
          fallback: { kind: "text", text },
          root: { kind: "text", nodeId: "progress", text },
        },
      },
      "view",
    );
  }

  async notice(
    occurrenceId: string,
    scope: PluginHostScope,
    severity: Severity,
    text: string,
  ): Promise<void> {
    const { instance } = this;
    await this.deliver(
      occurrenceId,
      scope,
      this.registrations.notice,
      {
        kind: "notification",
        target: this.target(scope),
        execution: {
          profileId: scope.profileId,
          configRevision: scope.configRevision,
          generation: instance.generation,
          runId: scope.runId,
        },
        key: {
          origin: instance.package.origin,
          packageId: instance.package.id,
          contributionId: NOTICE,
          generation: instance.generation,
        },
        severity,
        text: text.slice(0, 1024),
      },
      "notice",
    );
  }
}
