import { randomUUID } from "node:crypto";
import type {
  ChildModelRef,
  ChildRoleBinding,
  ChildSpawnOffer,
  ChildWorkEffect,
  ChildWorkSnapshot,
  HostChildWork,
} from "../../../protocol/src/child-work-contract.ts";
import type { ToolTarget } from "../../../protocol/src/plugin-customization-contract.ts";
import { resolveChildWork } from "../profiles/child-work.ts";
import { bindRoleFiles, readRoleFiles } from "./child-role-files.ts";
import { ovnfsPath } from "./child-cow.ts";
import { EffectRefusal } from "../plugins/effects.ts";
import { dropWorktree, startChild, worktreeAction } from "./child-work-start.ts";
import { keyOf } from "./child-fallback.ts";
import { executeChild, pendingRole } from "./child-work-run.ts";
import { backgroundRunning } from "./child-background.ts";
import { DEFAULT_CHILD_SETTINGS } from "../service/application/child-work-policy.ts";
import { EFFORT_ORDER } from "../service/application/child-delegation-policy.ts";
import type {
  Admitted,
  ChildCaller,
  ChildEntry,
  ChildWorkHost,
  ChildWorkOwnerOptions,
  Family,
} from "./child-work-types.ts";
export interface ChildExecutionOutcome {
  readonly outcome: NonNullable<ChildWorkSnapshot["outcome"]>;
  readonly text: string | null;
  readonly retirement: "quiescent" | "unknown";
  /** Set with `failed` when the provider erred or limited the request: the role's fallback chain moves on. */
  readonly failure?: "provider-error" | "rate-limit";
}
/** Host-owned structured lifetimes. Packages can request work, never supply its authority. */
export class RuntimeChildWork {
  private readonly families = new Map<string, Family>();
  private readonly childRuns = new Set<string>();
  private arbitration = Promise.resolve();
  private readonly input: ChildWorkOwnerOptions;
  private readonly host: ChildWorkHost;
  constructor(input: ChildWorkOwnerOptions) {
    this.input = input;
    this.host = {
      input,
      childRuns: this.childRuns,
      family: (runId) => this.family(runId),
      roles: (runId, caller) => this.roles(runId, caller),
      promote: (family) => this.promote(family),
      serialize: (operation) => this.serialize(operation),
      stop: (runId) => this.stop(runId),
    };
  }
  bind(parent: Admitted, tools: readonly ToolTarget[]): void {
    if (this.childRuns.has(parent.execution.runId)) return;
    if (this.families.has(parent.execution.runId)) throw new Error("child family is already bound");
    this.families.set(parent.execution.runId, {
      parent,
      ref: {
        identity: parent.admission.scope.identity,
        submissionId: parent.admission.scope.submissionId,
        execution: parent.execution,
      },
      config: this.withRoleFiles(
        this.configure(
          resolveChildWork(
            parent.admission.profile.profile.sections.pluginConfiguration.values["hostChildWork"],
          ),
        ),
      ),
      tools: structuredClone(tools),
      children: new Map(),
      keys: new Map(),
      accepting: true,
      stopping: false,
      revision: parent.admission.sequence,
      active: 0,
    });
  }
  /** The user's live parallelism setting bounds how many children run at once. */
  private configure(config: HostChildWork): HostChildWork {
    const parallel = this.input.parallel?.();
    return parallel === undefined
      ? config
      : {
          ...config,
          limits: {
            ...config.limits,
            active: parallel,
            providerRequests: Math.max(config.limits.providerRequests, parallel),
          },
        };
  }
  /** Agent role files (`.sypi/agents`, the user's folders) become roles under the profile's own bindings. */
  private withRoleFiles(config: HostChildWork): HostChildWork {
    const dirs = this.input.roleDirs?.() ?? [];
    if (dirs.length === 0 || config.roles.length === 0) return config;
    const approved = (this.input.settings?.() ?? DEFAULT_CHILD_SETTINGS).delegation.allowedModels;
    return {
      ...config,
      roles: [...config.roles, ...bindRoleFiles(readRoleFiles(dirs), config.roles, approved)],
    };
  }
  private serialize<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.arbitration.then(operation);
    this.arbitration = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
  private family(runId: string): Family {
    if (this.childRuns.has(runId))
      throw new EffectRefusal("not-authorized", "child delegation refused: depth-limit");
    const family = this.families.get(runId);
    if (!family || !family.accepting || family.stopping) throw new EffectRefusal("stale-scope");
    return family;
  }
  roles(
    runId: string,
    caller: ChildCaller,
  ): {
    parentRunId: string;
    contextRevision: string;
    roles: readonly ChildRoleBinding[];
    effectiveLimits: HostChildWork["limits"];
    spawn: ChildSpawnOffer;
  } {
    const family = this.family(runId);
    return {
      parentRunId: runId,
      contextRevision: family.revision,
      roles: family.config.roles.filter(
        (role) =>
          role.origin === caller.origin &&
          role.packageId === caller.packageId &&
          role.contributionId === caller.contributionId,
      ),
      effectiveLimits: family.config.limits,
      spawn: this.spawnOffer(family),
    };
  }
  /** What the user lets a package choose per spawn, under the cap, for the model to see. */
  private spawnOffer(family: Family): ChildSpawnOffer {
    const delegation = (this.input.settings?.() ?? DEFAULT_CHILD_SETTINGS).delegation;
    const cap = EFFORT_ORDER.indexOf(delegation.maxEffort);
    return {
      structured: delegation.structured,
      maxBackground: delegation.maxBackground,
      background: backgroundRunning(family),
      models: delegation.allowedModels.map((entry) => ({
        model: entry.modelReference,
        efforts: entry.efforts.filter((effort) => EFFORT_ORDER.indexOf(effort) <= cap),
      })),
      isolation: delegation.isolationBackend,
      ovnfs: ovnfsPath() !== undefined,
    };
  }
  async start(
    effect: Extract<ChildWorkEffect, { kind: "child.start" }>,
    caller: ChildCaller,
    assertCurrent: () => void,
  ): Promise<ChildWorkSnapshot> {
    return this.serialize(() => startChild(this.host, effect, caller, assertCurrent));
  }
  private promote(family: Family): void {
    for (const entry of family.children.values()) {
      if (entry.snapshot.lifecycle !== "queued") continue;
      if (!family.stopping && family.active >= family.config.limits.active) break;
      family.active++;
      // Reserve before yielding, so concurrent starts cannot overbook active capacity.
      entry.snapshot = { ...entry.snapshot, lifecycle: "running" };
      void executeChild(this.host, family, entry).catch((error: unknown) => {
        entry.done.reject(error);
      });
    }
  }
  async snapshot(
    parentRunId: string,
    childRunId: string,
    caller: ChildCaller,
  ): Promise<ChildWorkSnapshot> {
    const family = this.family(parentRunId);
    const entry = family.children.get(childRunId);
    if (
      !entry ||
      entry.snapshot.role.origin !== caller.origin ||
      entry.snapshot.role.packageId !== caller.packageId ||
      entry.snapshot.role.contributionId !== caller.contributionId
    )
      throw new EffectRefusal("not-authorized");
    return entry.snapshot;
  }
  async cancel(
    effect: Extract<ChildWorkEffect, { kind: "child.cancel" }>,
    caller: ChildCaller,
  ): Promise<ChildWorkSnapshot> {
    const snapshot = await this.snapshot(effect.parentRunId, effect.childRunId, caller);
    if (snapshot.version !== effect.expectedVersion) throw new EffectRefusal("revision-conflict");
    const entry = this.family(effect.parentRunId).children.get(effect.childRunId);
    if (!entry) throw new EffectRefusal("stale-scope");
    entry.controller.abort();
    if (entry.snapshot.lifecycle !== "terminal") {
      entry.snapshot = {
        ...entry.snapshot,
        lifecycle: entry.snapshot.lifecycle === "queued" ? "queued" : "stopping",
        retirement: "requested",
      };
      this.input.publish(entry.snapshot);
    }
    return entry.snapshot;
  }
  async awaitChild(
    parentRunId: string,
    childRunId: string,
    caller: ChildCaller,
    signal: AbortSignal,
  ): Promise<ChildWorkSnapshot> {
    const family = this.family(parentRunId);
    await this.snapshot(parentRunId, childRunId, caller);
    const entry = family.children.get(childRunId);
    if (!entry) throw new EffectRefusal("stale-scope");
    signal.throwIfAborted();
    let abort!: () => void;
    const cancelled = new Promise<never>((_resolve, reject) => {
      abort = () => reject(signal.reason);
      signal.addEventListener("abort", abort, { once: true });
    });
    try {
      await Promise.race([entry.done.promise, cancelled]);
      return entry.snapshot;
    } finally {
      signal.removeEventListener("abort", abort);
    }
  }
  async handoff(
    effect: Extract<ChildWorkEffect, { kind: "child.handoff" }>,
    caller: ChildCaller,
    assertCurrent: () => void,
  ) {
    return this.serialize(async () => {
      assertCurrent();
      const snapshot = await this.snapshot(effect.parentRunId, effect.childRunId, caller);
      const family = this.family(effect.parentRunId);
      const previous = snapshot.handoffs?.find((receipt) => receipt.key === effect.handoffKey);
      if (previous) {
        if (
          previous.summary !== effect.summary ||
          previous.previousContextRevision !== effect.expectedContextRevision ||
          previous.resultRevision !== effect.expectedResultRevision
        )
          throw new EffectRefusal("revision-conflict");
        return previous;
      }
      if (
        family.revision !== effect.expectedContextRevision ||
        snapshot.result?.revision !== effect.expectedResultRevision
      )
        throw new EffectRefusal("revision-conflict");
      assertCurrent();
      const receipt = await this.input.journal.children.handoff({
        id: randomUUID(),
        key: effect.handoffKey,
        parentRunId: effect.parentRunId,
        childRunId: effect.childRunId,
        resultRevision: effect.expectedResultRevision,
        previousContextRevision: family.revision,
        contextRevision: randomUUID(),
        summary: effect.summary,
        sequence: "0",
      });
      family.revision = receipt.contextRevision;
      const entry = family.children.get(effect.childRunId);
      if (entry) {
        entry.snapshot = {
          ...entry.snapshot,
          handoffs: [...(entry.snapshot.handoffs ?? []), receipt],
        };
        this.input.publish(entry.snapshot);
      }
      return receipt;
    });
  }
  async retireChild(
    parentRunId: string,
    childRunId: string,
    cancel = false,
  ): Promise<ChildWorkSnapshot> {
    const family = this.families.get(parentRunId);
    const entry = family?.children.get(childRunId);
    if (!entry) throw new EffectRefusal("stale-scope");
    if (cancel) entry.controller.abort();
    await entry.done.promise;
    if (entry.snapshot.retirement !== "quiescent")
      throw new Error("child retirement is unknown; reconciliation required");
    return entry.snapshot;
  }
  /** The user's Stop for one child, by its run ID; `false` when no live child has it. */
  stopChild(childRunId: string): boolean {
    for (const family of this.families.values()) {
      const entry = family.children.get(childRunId);
      if (!entry || entry.snapshot.lifecycle === "terminal") continue;
      entry.controller.abort();
      entry.snapshot = {
        ...entry.snapshot,
        lifecycle: entry.snapshot.lifecycle === "queued" ? "queued" : "stopping",
        retirement: "requested",
      };
      this.input.publish(entry.snapshot);
      return true;
    }
    return false;
  }
  private find(childRunId: string): { family: Family; entry: ChildEntry } | undefined {
    for (const family of this.families.values()) {
      const entry = family.children.get(childRunId);
      if (entry) return { family, entry };
    }
    return undefined;
  }
  /**
   * What an unfinished child may be moved between: the role it runs now and the models its profile
   * and its role's fallbacks reach. `undefined` for an unknown or finished child.
   */
  retargetable(childRunId: string):
    | {
        current: ChildRoleBinding;
        /** The chosen model and effort the next attempt runs on, while one waits. */
        next?: ChildRoleBinding;
        allowed: readonly ChildModelRef[];
      }
    | undefined {
    const found = this.find(childRunId);
    if (!found || found.entry.snapshot.lifecycle === "terminal") return undefined;
    const { family, entry } = found;
    const { roleId } = entry.snapshot.role;
    const next = pendingRole(entry, entry.snapshot.role);
    return {
      current: entry.current ?? entry.snapshot.role,
      ...(next === undefined ? {} : { next }),
      allowed: [
        entry.snapshot.role,
        ...(this.input.profileModels?.(family.parent) ?? []),
        ...(this.input.fallbacks?.()?.[roleId] ?? family.config.fallbacks?.[roleId] ?? []),
      ],
    };
  }
  /** Sets the model and effort the child's next attempt runs on; refused once it is stopping or finished. */
  retarget(childRunId: string, binding: ChildModelRef, effort: string | null): void {
    const entry = this.find(childRunId)?.entry;
    if (
      !entry ||
      entry.snapshot.lifecycle === "terminal" ||
      entry.snapshot.lifecycle === "stopping" ||
      entry.controller.signal.aborted
    )
      throw new EffectRefusal("stale-scope", "child is not running or queued");
    const chosen = {
      credentialReference: binding.credentialReference,
      modelReference: binding.modelReference,
    };
    if (entry.attempted.has(keyOf(chosen)))
      throw new EffectRefusal(
        "stale-scope",
        "the child already ran on that model and credential in this run; choose another",
      );
    this.input.validateRole?.({ ...entry.snapshot.role, ...chosen, effort });
    entry.pending = { binding: chosen, effort, used: false };
  }
  stop(runId: string): void {
    const family = this.families.get(runId);
    if (!family) return;
    family.stopping = true;
    family.accepting = false;
    for (const entry of family.children.values()) {
      entry.controller.abort();
      if (entry.snapshot.lifecycle !== "terminal") {
        entry.snapshot = {
          ...entry.snapshot,
          lifecycle: entry.snapshot.lifecycle === "queued" ? "queued" : "stopping",
          retirement: "requested",
        };
        this.input.publish(entry.snapshot);
      }
    }
    this.promote(family);
  }
  /** Waits for every child to end; resolves to how many background children were still working, whose results the turn has not seen. */
  async join(runId: string): Promise<number> {
    const family = this.families.get(runId);
    if (!family) return 0;
    const late = backgroundRunning(family);
    await this.arbitration;
    family.accepting = false;
    await Promise.all([...family.children.values()].map((entry) => entry.done.promise));
    // A worktree nobody applied is dropped with its family, unless the user keeps them all.
    if (!this.input.worktrees?.keepAll)
      await Promise.all(
        [...family.children.values()].map((entry) =>
          dropWorktree(this.input, entry).catch(() => {}),
        ),
      );
    if ([...family.children.values()].some((entry) => entry.snapshot.retirement !== "quiescent"))
      throw new Error("child family retirement is unknown; reconciliation required");
    this.families.delete(runId);
    return late;
  }
  /** Whether a live child works in its own worktree. */
  isolated(childRunId: string): boolean {
    for (const family of this.families.values())
      if (family.children.get(childRunId)?.worktree) return true;
    return false;
  }
  /** What an isolated child changed, then Apply (merge into the workspace) or Discard; both end its worktree. */
  async worktree(
    effect: Extract<ChildWorkEffect, { kind: "child.worktree" }>,
    caller: ChildCaller,
    assertCurrent: () => void,
  ): Promise<{
    state: "active" | "applied" | "discarded";
    branch: string;
    files: readonly string[];
    stat: string;
    patch: string;
  }> {
    return this.serialize(() => worktreeAction(this.host, effect, caller, assertCurrent));
  }
}
