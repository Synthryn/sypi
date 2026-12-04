import { isChildWorkEffect } from "../../../protocol/src/child-work-contract.ts";
import type {
  PluginHostEffectSpec,
  PluginHostJson,
} from "../../../protocol/src/plugin-host-contract.ts";
import type { RuntimeChildWork } from "../sessions/child-work.ts";
import type { PluginGenerationRegistry } from "./generations.ts";
import { EffectRefusal, type EffectBackend, type EffectBackendContext } from "./effects.ts";

/** What a command asked the host to run model-free: a role's task, or the package's own tool. */
export type Delegation =
  | { readonly roleId: string; readonly task: string }
  | { readonly tool: string; readonly input: PluginHostJson };

export interface ChildDelegationResult {
  value: PluginHostJson;
  retirement: "quiescent" | "unknown";
  completed: boolean;
}

/** Child effects retain the admitted run and contribution, never a package-supplied owner. */
export class PluginChildBackend implements EffectBackend {
  readonly capMs = 120000;
  private owner: RuntimeChildWork | undefined;
  private generations: PluginGenerationRegistry | undefined;
  private readonly fenced = new Set<string>();
  private readonly admitting = new Map<string, Set<Promise<void>>>();
  private readonly active = new Map<
    string,
    {
      instanceId: string;
      parentRunId: string;
      done: Promise<unknown>;
    }
  >();
  private readonly delegations = new Map<string, Set<Promise<void>>>();
  private readonly commands = new Map<
    string,
    (request: Delegation, signal: AbortSignal) => Promise<ChildDelegationResult>
  >();
  bindCommand(
    operationId: string,
    delegate: (request: Delegation, signal: AbortSignal) => Promise<ChildDelegationResult>,
  ): () => void {
    this.commands.set(operationId, delegate);
    return () => this.commands.delete(operationId);
  }
  bind(owner: RuntimeChildWork, generations: PluginGenerationRegistry): () => void {
    if (this.owner) throw new Error("child owner is already bound");
    this.owner = owner;
    this.generations = generations;
    return () => {
      if (this.owner !== owner) return;
      this.owner = undefined;
      this.generations = undefined;
    };
  }
  retains(instanceId: string): boolean {
    return (
      this.delegations.has(instanceId) ||
      [...this.active.values()].some((entry) => entry.instanceId === instanceId)
    );
  }
  async settle(instanceId: string, cancel: boolean): Promise<void> {
    if (cancel) this.fenced.add(instanceId);
    const admitting = this.admitting.get(instanceId);
    if (admitting) await Promise.all(admitting);
    const active = [...this.active].filter(([, entry]) => entry.instanceId === instanceId);
    const retiring = active.map(([, entry]) => entry.done);
    if (cancel && this.owner) {
      const owner = this.owner;
      retiring.push(
        ...active.map(([runId, entry]) => owner.retireChild(entry.parentRunId, runId, true)),
      );
    }
    const delegations = this.delegations.get(instanceId);
    const retirement = await Promise.allSettled([...retiring, ...(delegations ?? [])]);
    const failures = retirement.flatMap((result) =>
      result.status === "rejected" ? [result.reason as unknown] : [],
    );
    if (failures.length) throw new AggregateError(failures, "Child retirement is uncertain");
  }
  async prepare(effect: PluginHostEffectSpec, context: EffectBackendContext) {
    const { occurrence } = context;
    const owner = this.owner;
    if (!owner || !isChildWorkEffect(effect)) throw new EffectRefusal("unavailable");
    if (
      occurrence.purpose !== "invocation" ||
      occurrence.runId !== effect.parentRunId ||
      !occurrence.operationId ||
      !occurrence.contributionId
    )
      throw new EffectRefusal("stale-scope");
    if (effect.kind === "child.delegate") {
      const delegate = this.commands.get(occurrence.operationId);
      if (!delegate) throw new EffectRefusal("not-authorized");
      return {
        dispatch: async () => {
          context.assertCurrent();
          const instanceId = occurrence.instance.instanceId;
          if (this.fenced.has(instanceId)) throw new EffectRefusal("stale-instance");
          const done = delegate(
            "tool" in effect
              ? { tool: effect.tool, input: effect.input }
              : { roleId: effect.roleId, task: effect.task },
            context.signal,
          );
          let pending = this.delegations.get(instanceId);
          if (!pending) {
            pending = new Set();
            this.delegations.set(instanceId, pending);
          }
          const retirement = done.then((result) => {
            if (result.retirement !== "quiescent")
              throw new Error("Delegation retirement is uncertain");
            pending.delete(retirement);
            if (pending.size === 0) this.delegations.delete(instanceId);
            return undefined;
          });
          pending.add(retirement);
          void retirement.catch(() => {});
          const result = await done;
          await retirement;
          if (!result.completed) throw new Error("Delegation did not complete");
          return result.value;
        },
        release() {},
      };
    }
    const caller = {
      origin: occurrence.instance.package.origin,
      packageId: occurrence.instance.package.id,
      contributionId: occurrence.contributionId,
    };
    return {
      dispatch: async (): Promise<PluginHostJson> => {
        context.assertCurrent();
        let value: unknown;
        switch (effect.kind) {
          case "child.roles":
            value = owner.roles(effect.parentRunId, caller);
            break;
          case "child.start": {
            const instanceId = occurrence.instance.instanceId;
            if (this.fenced.has(instanceId)) throw new EffectRefusal("stale-instance");
            const lease = this.generations?.acquire(
              occurrence.instance.generation,
              "invocation",
              context.actionId,
            );
            let finishAdmission!: () => void;
            const admission = new Promise<void>((resolve) => {
              finishAdmission = resolve;
            });
            let pending = this.admitting.get(instanceId);
            if (!pending) {
              pending = new Set();
              this.admitting.set(instanceId, pending);
            }
            pending.add(admission);
            let retained = false;
            try {
              const snapshot = await owner.start(effect, caller, () => context.assertCurrent());
              const runId = snapshot.child.execution.runId;
              value = snapshot;
              if (
                !this.active.has(runId) &&
                snapshot.retirement !== "quiescent" &&
                effect.detached !== true
              ) {
                const done = owner.retireChild(effect.parentRunId, runId).then(() => {
                  this.active.delete(runId);
                  lease?.release();
                  return undefined;
                });
                this.active.set(runId, {
                  instanceId: occurrence.instance.instanceId,
                  parentRunId: effect.parentRunId,
                  done,
                });
                // Lifecycle settlement observes this rejection and retains unknown ownership.
                void done.catch(() => {});
                retained = true;
              }
            } finally {
              if (!retained) lease?.release();
              pending.delete(admission);
              if (pending.size === 0) this.admitting.delete(instanceId);
              finishAdmission();
            }
            break;
          }
          case "child.status":
            value = await owner.snapshot(effect.parentRunId, effect.childRunId, caller);
            break;
          case "child.await":
            value = await owner.awaitChild(
              effect.parentRunId,
              effect.childRunId,
              caller,
              context.signal,
            );
            break;
          case "child.cancel":
            value = await owner.cancel(effect, caller);
            break;
          case "child.worktree":
            value = await owner.worktree(effect, caller, () => context.assertCurrent());
            break;
          case "child.handoff":
            value = await owner.handoff(effect, caller, () => context.assertCurrent());
            break;
          case "child.message":
            value = await owner.message(effect, caller, () => context.assertCurrent());
            break;
          case "child.revive":
            value = await owner.revive(effect, caller, () => context.assertCurrent());
            break;
        }
        return value as PluginHostJson;
      },
      release() {},
    };
  }
}
