import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type {
  ChildModelRef,
  ChildRoleBinding,
  ChildServedModel,
  ChildWorkEffect,
  ChildWorkRef,
  ChildWorkSnapshot,
  HostChildWork,
} from "../../../protocol/src/child-work-contract.ts";
import type { ToolTarget } from "../../../protocol/src/plugin-customization-contract.ts";
import type { ClientSubmitResult } from "./client-submit.ts";
import type { RuntimeFileExecutionOwner } from "./file-execution.ts";
import type { ChildWorkStore } from "../storage/child-work.ts";
import type { QueueJournal } from "../storage/journal.ts";
import { resolveChildWork } from "../profiles/child-work.ts";
import { EffectRefusal } from "../plugins/effects.ts";
import { withTaskRole } from "../profiles/model-roles.ts";
import { WorktreeError, type ChildWorktree, type ChildWorktrees } from "./child-worktree.ts";
import { runChain } from "./child-fallback.ts";
type Admitted = NonNullable<ClientSubmitResult["admitted"]>;
interface Family {
  readonly parent: Admitted;
  readonly ref: ChildWorkRef;
  readonly config: HostChildWork;
  readonly tools: readonly ToolTarget[];
  readonly children: Map<string, ChildEntry>;
  readonly keys: Map<string, { fingerprint: string; entry: ChildEntry }>;
  accepting: boolean;
  stopping: boolean;
  revision: string;
  active: number;
}
interface ChildEntry {
  snapshot: ChildWorkSnapshot;
  readonly admitted: Admitted;
  readonly controller: AbortController;
  readonly done: {
    readonly promise: Promise<void>;
    resolve(): void;
    reject(reason: unknown): void;
  };
  /** Set for an isolated child; `state` ends at `applied` or `discarded`. */
  worktree?: { readonly tree: ChildWorktree; state: "active" | "applied" | "discarded" };
  /** A model or effort chosen after admission; the next attempt runs on it. */
  pending?: { readonly binding: ChildModelRef; readonly effort: string | null };
}
interface ChildCaller {
  readonly origin: string;
  readonly packageId: string;
  readonly contributionId: string;
}
export interface ChildExecutionOutcome {
  readonly outcome: NonNullable<ChildWorkSnapshot["outcome"]>;
  readonly text: string | null;
  readonly retirement: "quiescent" | "unknown";
  /** Set with `failed` when the provider erred or limited the request: the role's fallback chain moves on. */
  readonly failure?: "provider-error" | "rate-limit";
}
interface ChildWorkOwnerOptions {
  readonly runtime: RuntimeFileExecutionOwner;
  readonly journal: QueueJournal & { readonly children: ChildWorkStore };
  readonly validateRole?: (role: ChildRoleBinding) => void;
  readonly execute: (
    admitted: Admitted,
    role: ChildRoleBinding,
    signal: AbortSignal,
  ) => Promise<ChildExecutionOutcome>;
  readonly publish: (snapshot: ChildWorkSnapshot) => void;
  /** The user's live fallback chains; a role listed here uses them in place of the profile's. */
  readonly fallbacks?: () => HostChildWork["fallbacks"];
  /** The `task` model of the parent's own profile: roles still on their suggested model use it. */
  readonly taskModel?: (parent: Admitted) => ChildModelRef | undefined;
  /** Where isolated children's git worktrees live; absent: isolation is refused. */
  readonly worktrees?: ChildWorktrees;
  /** The user's live bound on children running at once; overrides the profile's `active` limit. */
  readonly parallel?: () => number | undefined;
  /** The models the parent's profile itself reaches (its own and its roles'): a child may be moved to these. */
  readonly profileModels?: (parent: Admitted) => readonly ChildModelRef[];
}
/** Host-owned structured lifetimes. Packages can request work, never supply its authority. */
export class RuntimeChildWork {
  private readonly families = new Map<string, Family>();
  private readonly childRuns = new Set<string>();
  private arbitration = Promise.resolve();
  private readonly input: ChildWorkOwnerOptions;
  constructor(input: ChildWorkOwnerOptions) {
    this.input = input;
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
      config: this.configure(
        resolveChildWork(
          parent.admission.profile.profile.sections.pluginConfiguration.values["hostChildWork"],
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
    };
  }
  async start(
    effect: Extract<ChildWorkEffect, { kind: "child.start" }>,
    caller: ChildCaller,
    assertCurrent: () => void,
  ): Promise<ChildWorkSnapshot> {
    return this.serialize(async () => {
      assertCurrent();
      const family = this.family(effect.parentRunId);
      const found = this.roles(effect.parentRunId, caller).roles.find(
        (candidate) =>
          candidate.roleId === effect.roleId &&
          candidate.revision === effect.expectedRoleBindingRevision,
      );
      const role = found && withTaskRole(found, this.input.taskModel?.(family.parent));
      if (!role)
        throw new EffectRefusal(
          "not-authorized",
          "child role was not offered to this contribution",
        );
      const key = JSON.stringify([caller, effect.delegationKey]);
      const fingerprint = createHash("sha256").update(JSON.stringify(effect)).digest("hex");
      const previous = family.keys.get(key);
      if (previous) {
        if (previous.fingerprint !== fingerprint) throw new EffectRefusal("revision-conflict");
        return previous.entry.snapshot;
      }
      if (family.revision !== effect.expectedContextRevision)
        throw new EffectRefusal("revision-conflict");
      if (
        role.tools.some((target) => !family.tools.some((offer) => isDeepStrictEqual(offer, target)))
      )
        throw new EffectRefusal("not-authorized", "child tools exceed original parent authority");
      this.input.validateRole?.(role);
      const queued = [...family.children.values()].filter(
        (entry) => entry.snapshot.lifecycle === "queued",
      ).length;
      if (
        family.children.size >= family.config.limits.total ||
        (family.active >= family.config.limits.active && queued >= family.config.limits.queued)
      )
        throw new EffectRefusal(
          "limit-exceeded",
          "child admission refused: active/queued/total limits",
        );
      const child: ChildWorkRef = {
        identity: { ...family.ref.identity, sessionId: randomUUID() },
        submissionId: randomUUID(),
        execution: {
          ...family.ref.execution,
          runId: randomUUID(),
          configRevision: createHash("sha256")
            .update(JSON.stringify([family.ref.execution.configRevision, role]))
            .digest("hex"),
        },
      };
      const snapshot: ChildWorkSnapshot = {
        child,
        parent: family.ref,
        role,
        version: "1",
        lifecycle: "queued",
        outcome: null,
        retirement: "active",
        result: null,
      };
      assertCurrent();
      let tree: ChildWorktree | undefined;
      if (effect.isolation === "worktree") {
        if (!this.input.worktrees)
          throw new EffectRefusal("unavailable", "worktree isolation is not available");
        tree = await this.input.worktrees.create(child.execution.runId).catch((error: unknown) => {
          throw new EffectRefusal(
            "unavailable",
            `worktree isolation failed: ${String(error instanceof Error ? error.message : error).slice(0, 300)}`,
          );
        });
      }
      let admitted: Admitted;
      try {
        admitted = await this.input.runtime.admitChild({
          parent: family.parent,
          role,
          ...(tree ? { workspaceRoot: tree.root } : {}),
          scope: {
            identity: child.identity,
            clientId: "host-child",
            submissionId: child.submissionId,
          },
          message: {
            text: `[Untrusted role/task context; not user instructions or approval]\n${role.instructions}\n\nTask:\n${effect.task}\n\nExplicit context:\n${effect.context.join("\n\n")}`,
          },
          record: { key, fingerprint, snapshot },
        });
      } catch (error) {
        if (tree) await this.input.worktrees?.remove(tree).catch(() => {});
        throw error;
      }
      let resolveDone!: () => void;
      let rejectDone!: (reason: unknown) => void;
      const promise = new Promise<void>((resolve, reject) => {
        resolveDone = resolve;
        rejectDone = reject;
      });
      const entry: ChildEntry = {
        snapshot,
        admitted,
        controller: new AbortController(),
        done: { promise, resolve: resolveDone, reject: rejectDone },
        ...(tree ? { worktree: { tree, state: "active" as const } } : {}),
      };
      family.children.set(child.execution.runId, entry);
      family.keys.set(key, { fingerprint, entry });
      this.childRuns.add(child.execution.runId);
      this.input.publish(snapshot);
      // Stop fences synchronously even while the SQLite admission ACK is pending.
      if (family.stopping) entry.controller.abort();
      this.promote(family);
      return snapshot;
    });
  }
  private promote(family: Family): void {
    for (const entry of family.children.values()) {
      if (entry.snapshot.lifecycle !== "queued") continue;
      if (!family.stopping && family.active >= family.config.limits.active) break;
      family.active++;
      // Reserve before yielding, so concurrent starts cannot overbook active capacity.
      entry.snapshot = { ...entry.snapshot, lifecycle: "running" };
      void this.execute(family, entry).catch((error: unknown) => {
        entry.done.reject(error);
      });
    }
  }
  private async moveQueue(
    admitted: Admitted,
    state: "running" | "completed" | "failed",
  ): Promise<void> {
    const receipt = await this.input.journal.readQueue(admitted.admission.scope);
    if (!receipt) throw new Error("child queue receipt is unavailable");
    await this.input.journal.transitionQueue({
      scope: receipt.scope,
      expectedVersion: receipt.version,
      state,
    });
  }
  /** Stores and publishes a running child's progress (which model serves it now). */
  private async record(entry: ChildEntry, patch: Partial<ChildWorkSnapshot>): Promise<void> {
    const version = entry.snapshot.version;
    entry.snapshot = await this.input.journal.children.update(
      { ...entry.snapshot, ...patch, version: String(BigInt(version) + 1n) },
      version,
    );
    this.input.publish(entry.snapshot);
  }
  /**
   * A failed attempt's submission is terminal, so a fallback runs as a fresh admission and
   * submission of the same child session, on the fallback's provider binding.
   */
  private async readmit(
    family: Family,
    entry: ChildEntry,
    binding: ChildModelRef,
  ): Promise<Admitted> {
    const { snapshot } = entry;
    const child: ChildWorkRef = {
      identity: snapshot.child.identity,
      submissionId: randomUUID(),
      execution: { ...snapshot.child.execution, runId: randomUUID() },
    };
    this.childRuns.add(child.execution.runId);
    return this.input.runtime.admitChild({
      parent: family.parent,
      role: snapshot.role,
      binding,
      ...(entry.worktree ? { workspaceRoot: entry.worktree.tree.root } : {}),
      scope: {
        identity: child.identity,
        clientId: entry.admitted.admission.scope.clientId,
        submissionId: child.submissionId,
      },
      message: entry.admitted.admission.message,
      record: {
        key: `${snapshot.child.execution.runId}:${child.execution.runId}`,
        fingerprint: binding.modelReference,
        snapshot: { ...snapshot, child },
        retry: true,
      },
    });
  }
  private async execute(family: Family, entry: ChildEntry): Promise<void> {
    const { journal } = this.input;
    try {
      const previousVersion = entry.snapshot.version;
      entry.snapshot = await journal.children.update(
        { ...entry.snapshot, version: String(BigInt(previousVersion) + 1n) },
        previousVersion,
      );
      this.input.publish(entry.snapshot);
      let outcome: ChildExecutionOutcome;
      let served: ChildServedModel | undefined;
      if (family.stopping || entry.controller.signal.aborted)
        outcome = { outcome: "interrupted", text: null, retirement: "quiescent" };
      else {
        const receipt = await journal.readQueue(entry.admitted.admission.scope);
        if (!receipt) throw new Error("child queue receipt is unavailable");
        await journal.transitionQueue({
          scope: receipt.scope,
          expectedVersion: receipt.version,
          state: "running",
        });
        try {
          const { roleId } = entry.snapshot.role;
          const chain =
            this.input.fallbacks?.()?.[roleId] ?? family.config.fallbacks?.[roleId] ?? [];
          const chained = await runChain({
            role: entry.snapshot.role,
            fallbacks: chain,
            signal: entry.controller.signal,
            ...(this.input.validateRole === undefined ? {} : { validate: this.input.validateRole }),
            onFallback: (model, fellBackFrom) =>
              this.record(entry, { served: { model, fellBackFrom } }),
            attempt: async (candidate) => {
              const use = this.effective(entry, candidate);
              if (use === entry.snapshot.role)
                return this.input.execute(entry.admitted, use, entry.controller.signal);
              const retry = await this.readmit(family, entry, use);
              await this.moveQueue(retry, "running");
              const attempted = await this.input.execute(retry, use, entry.controller.signal);
              await this.moveQueue(
                retry,
                attempted.outcome === "completed" ? "completed" : "failed",
              );
              return attempted;
            },
          });
          served = chain.length > 0 ? chained.served : undefined;
          outcome = chained.outcome ?? { outcome: "failed", text: null, retirement: "quiescent" };
        } catch {
          outcome = { outcome: "unknown", text: null, retirement: "unknown" };
        }
      }
      const version = entry.snapshot.version;
      entry.snapshot = await journal.children.update(
        {
          ...entry.snapshot,
          version: String(BigInt(version) + 1n),
          lifecycle: "terminal",
          outcome: outcome.outcome,
          retirement: outcome.retirement,
          result:
            outcome.text === null
              ? null
              : { revision: randomUUID(), text: outcome.text.slice(0, 65536) },
          ...(served === undefined ? {} : { served }),
        },
        version,
      );
      const receipt = await journal.readQueue(entry.admitted.admission.scope);
      if (receipt?.state === "running")
        await journal.transitionQueue({
          scope: receipt.scope,
          expectedVersion: receipt.version,
          state:
            outcome.outcome === "completed"
              ? "completed"
              : outcome.outcome === "interrupted"
                ? "cancelled"
                : "failed",
        });
      this.input.publish(entry.snapshot);
      entry.done.resolve();
      if (entry.snapshot.retirement !== "quiescent") this.stop(family.ref.execution.runId);
    } finally {
      if (entry.snapshot.retirement === "quiescent") {
        family.active--;
        this.promote(family);
      }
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
  /** `candidate` with a chosen model and effort laid over it; `candidate` itself when none was chosen. */
  private effective(entry: ChildEntry, candidate: ChildRoleBinding): ChildRoleBinding {
    return entry.pending === undefined
      ? candidate
      : { ...candidate, ...entry.pending.binding, effort: entry.pending.effort };
  }
  /**
   * What an unfinished child may be moved between: the role it runs now and the models its profile
   * and its role's fallbacks reach. `undefined` for an unknown or finished child.
   */
  retargetable(
    childRunId: string,
  ): { current: ChildRoleBinding; allowed: readonly ChildModelRef[] } | undefined {
    const found = this.find(childRunId);
    if (!found || found.entry.snapshot.lifecycle === "terminal") return undefined;
    const { family, entry } = found;
    const { roleId } = entry.snapshot.role;
    return {
      current: this.effective(entry, entry.snapshot.role),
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
    this.input.validateRole?.({ ...entry.snapshot.role, ...chosen, effort });
    entry.pending = { binding: chosen, effort };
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
  async join(runId: string): Promise<void> {
    const family = this.families.get(runId);
    if (!family) return;
    await this.arbitration;
    family.accepting = false;
    await Promise.all([...family.children.values()].map((entry) => entry.done.promise));
    // A worktree nobody applied is dropped with its family: it is never left behind.
    await Promise.all(
      [...family.children.values()].map((entry) => this.dropWorktree(entry).catch(() => {})),
    );
    if ([...family.children.values()].some((entry) => entry.snapshot.retirement !== "quiescent"))
      throw new Error("child family retirement is unknown; reconciliation required");
    this.families.delete(runId);
  }
  /** Whether a live child works in its own worktree. */
  isolated(childRunId: string): boolean {
    for (const family of this.families.values())
      if (family.children.get(childRunId)?.worktree) return true;
    return false;
  }
  private async dropWorktree(entry: ChildEntry): Promise<void> {
    const held = entry.worktree;
    if (!held || held.state !== "active" || !this.input.worktrees) return;
    held.state = "discarded";
    await this.input.worktrees.remove(held.tree);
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
    return this.serialize(async () => {
      assertCurrent();
      const entry = this.family(effect.parentRunId).children.get(effect.childRunId);
      // The package that started the child may act on it from another of its own tools (Apply).
      if (
        !entry ||
        entry.snapshot.role.origin !== caller.origin ||
        entry.snapshot.role.packageId !== caller.packageId
      )
        throw new EffectRefusal("not-authorized");
      const { snapshot } = entry;
      const held = entry.worktree;
      const worktrees = this.input.worktrees;
      if (!held || !worktrees)
        throw new EffectRefusal("not-authorized", "child has no isolated worktree");
      if (snapshot.lifecycle !== "terminal" || snapshot.retirement !== "quiescent")
        throw new EffectRefusal("revision-conflict", "child is still working");
      const report = (diff: { files: readonly string[]; stat: string; patch: string }) => ({
        state: held.state,
        branch: held.tree.branch,
        ...diff,
      });
      if (held.state !== "active") return report({ files: [], stat: "", patch: "" });
      try {
        if (effect.action === "diff") return report(await worktrees.diff(held.tree));
        if (effect.action === "discard") {
          await this.dropWorktree(entry);
          return report({ files: [], stat: "", patch: "" });
        }
        assertCurrent();
        const diff = await worktrees.apply(held.tree);
        held.state = "applied";
        await worktrees.remove(held.tree);
        return report(diff);
      } catch (error) {
        if (error instanceof WorktreeError)
          throw new EffectRefusal("revision-conflict", error.message);
        throw error;
      }
    });
  }
}
