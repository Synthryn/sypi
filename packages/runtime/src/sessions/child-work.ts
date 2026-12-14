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
import { reviveChild } from "./child-work-revive.ts";
import { steerChild } from "./child-steer.ts";
import { backgroundRunning } from "./child-background.ts";
import { DEFAULT_CHILD_SETTINGS } from "../service/application/child-work-policy.ts";
import {
  EFFORT_ORDER,
  withApprovedModels,
} from "../service/application/child-delegation-policy.ts";
import type {
  Admitted,
  ChildCaller,
  ChildEntry,
  ChildWorkHost,
  ChildWorkOwnerOptions,
  Family,
} from "./child-work-types.ts";
/** How long closing the runtime waits for stopped children to record their end; later ones are recovered as unknown. */
export const CHILD_STOP_BUDGET_MS = 5_000;
/** Finished children kept per runtime for revival or a late question, oldest first out. */
const RETAINED_MAX = 32;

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
  /** Children of earlier turns that a later turn of the session may still ask about, message or revive. */
  private readonly retained = new Map<string, Family>();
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
      stop: (runId, keepDetached) => this.stop(runId, keepDetached),
      detachedRunning: () => this.detachedRunning(),
      everyChild: () => this.everyChild(),
    };
  }
  bind(parent: Admitted, tools: readonly ToolTarget[]): void {
    if (this.childRuns.has(parent.execution.runId)) return;
    if (this.families.has(parent.execution.runId)) throw new Error("child family is already bound");
    const approved = [
      ...(this.input.approvedModels?.(parent.admission.scope.identity.sessionId) ?? []),
    ];
    this.families.set(parent.execution.runId, {
      parent,
      ref: {
        identity: parent.admission.scope.identity,
        submissionId: parent.admission.scope.submissionId,
        execution: parent.execution,
      },
      config: this.withRoleFiles(
        parent,
        this.configure(
          resolveChildWork(
            parent.admission.profile.profile.sections.pluginConfiguration.values["hostChildWork"],
          ),
        ),
        approved,
      ),
      tools: structuredClone(tools),
      children: new Map(),
      keys: new Map(),
      accepting: true,
      stopping: false,
      revision: parent.admission.sequence,
      active: 0,
      approved,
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
  private withRoleFiles(
    parent: Admitted,
    config: HostChildWork,
    approvedModels: readonly ChildModelRef[],
  ): HostChildWork {
    const dirs = this.input.roleDirs?.(parent) ?? [];
    if (dirs.length === 0 || config.roles.length === 0) return config;
    const approved = withApprovedModels(
      (this.input.settings?.() ?? DEFAULT_CHILD_SETTINGS).delegation,
      approvedModels,
    ).allowedModels;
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
    const delegation = withApprovedModels(
      (this.input.settings?.() ?? DEFAULT_CHILD_SETTINGS).delegation,
      family.approved,
    );
    const cap = EFFORT_ORDER.indexOf(delegation.maxEffort);
    return {
      structured: delegation.structured,
      maxBackground: delegation.maxBackground,
      background: backgroundRunning(family),
      maxDetached: delegation.maxDetached,
      detached: this.detachedRunning(),
      revive: delegation.revive,
      models: delegation.allowedModels.map((entry) => ({
        model: entry.modelReference,
        efforts: entry.efforts.filter((effort) => EFFORT_ORDER.indexOf(effort) <= cap),
      })),
      isolation: delegation.isolationBackend,
      ovnfs: ovnfsPath(delegation.ovnfsPath) !== undefined,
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
      if (
        !family.stopping &&
        !entry.controller.signal.aborted &&
        family.active >= family.config.limits.active
      )
        continue;
      family.active++;
      // Reserve before yielding, so concurrent starts cannot overbook active capacity.
      entry.snapshot = { ...entry.snapshot, lifecycle: "running" };
      void executeChild(this.host, family, entry).catch((error: unknown) => {
        entry.done.reject(error);
      });
    }
  }
  /**
   * The child of this session a package may act on, by any turn of it: the current run's own, or
   * one a past turn left behind (detached, or finished and kept). Another session's child, or
   * another package's, is never found.
   */
  private locate(
    parentRunId: string,
    childRunId: string,
    caller: ChildCaller,
  ): { family: Family; entry: ChildEntry } {
    const current = this.family(parentRunId);
    const found = this.find(childRunId);
    const mine = current.parent.admission.scope.identity;
    const theirs = found?.family.parent.admission.scope.identity;
    if (
      !found ||
      theirs?.runtimeId !== mine.runtimeId ||
      theirs.historyId !== mine.historyId ||
      theirs.sessionId !== mine.sessionId ||
      found.entry.snapshot.role.origin !== caller.origin ||
      found.entry.snapshot.role.packageId !== caller.packageId
    )
      throw new EffectRefusal("not-authorized");
    return found;
  }
  async snapshot(
    parentRunId: string,
    childRunId: string,
    caller: ChildCaller,
  ): Promise<ChildWorkSnapshot> {
    return this.locate(parentRunId, childRunId, caller).entry.snapshot;
  }
  async cancel(
    effect: Extract<ChildWorkEffect, { kind: "child.cancel" }>,
    caller: ChildCaller,
  ): Promise<ChildWorkSnapshot> {
    const { entry } = this.locate(effect.parentRunId, effect.childRunId, caller);
    if (entry.snapshot.version !== effect.expectedVersion)
      throw new EffectRefusal("revision-conflict");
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
    const { entry } = this.locate(parentRunId, childRunId, caller);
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
  /**
   * A follow-up for a child of this session: a live one reads it as its next input; a finished
   * or stopped one is revived with it. Never changes the child's role, model or grants.
   */
  async message(
    effect: Extract<ChildWorkEffect, { kind: "child.message" }>,
    caller: ChildCaller,
    assertCurrent: () => void,
  ): Promise<{ delivery: "queued" | "revived"; snapshot: ChildWorkSnapshot }> {
    return this.serialize(async () => {
      assertCurrent();
      const { family, entry } = this.locate(effect.parentRunId, effect.childRunId, caller);
      if (entry.snapshot.lifecycle === "terminal") {
        const snapshot = await reviveChild(this.host, family, entry, effect.text);
        this.keep(family);
        return { delivery: "revived", snapshot };
      }
      if (entry.snapshot.lifecycle === "stopping" || entry.controller.signal.aborted)
        throw new EffectRefusal("revision-conflict", "the agent is stopping");
      const session = family.parent.admission.scope.identity.sessionId;
      if (this.input.post?.(session, effect.childRunId, effect.text) !== true)
        throw new EffectRefusal("unavailable", "the message could not be delivered");
      return { delivery: "queued", snapshot: entry.snapshot };
    });
  }
  /** Resumes a finished or stopped child from its saved transcript, on the role and grants it started with. */
  async revive(
    effect: Extract<ChildWorkEffect, { kind: "child.revive" }>,
    caller: ChildCaller,
    assertCurrent: () => void,
  ): Promise<ChildWorkSnapshot> {
    return this.serialize(async () => {
      assertCurrent();
      const { family, entry } = this.locate(effect.parentRunId, effect.childRunId, caller);
      const snapshot = await reviveChild(
        this.host,
        family,
        entry,
        effect.text,
        effect.awaited === true,
      );
      this.keep(family);
      return snapshot;
    });
  }
  /**
   * The user's Revive of one finished or stopped child, by its run ID. Throws an
   * `EffectRefusal` when the child is unknown, still working, or may not be revived.
   */
  async reviveByUser(childRunId: string): Promise<ChildWorkSnapshot> {
    return this.serialize(async () => {
      const found = this.find(childRunId);
      if (!found) throw new EffectRefusal("stale-scope", "that agent is not kept any more");
      const snapshot = await reviveChild(this.host, found.family, found.entry, undefined);
      this.keep(found.family);
      return snapshot;
    });
  }
  /** The user's message to one child, by its run ID; see `steerChild`. */
  steerByUser(childRunId: string, text: string) {
    return this.serialize(async () =>
      steerChild(this.input, this.find(childRunId), childRunId, text),
    );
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
      if (!family.children.has(effect.childRunId)) throw new EffectRefusal("not-authorized");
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
  /**
   * Stops a run's children. With `keepDetached` (the turn ended on its own) detached children keep
   * working; a Stop by the user, or the end of the session, passes nothing and ends them all.
   */
  stop(runId: string, keepDetached = false): void {
    const family = this.families.get(runId);
    if (!family) return;
    family.accepting = false;
    if (!keepDetached) family.stopping = true;
    for (const entry of family.children.values()) {
      if (keepDetached && entry.detached === true) continue;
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
  /** The user's Stop of a session: every child of it ends, detached ones included. */
  stopSession(sessionId: string): void {
    for (const [runId, family] of this.families)
      if (family.parent.admission.scope.identity.sessionId === sessionId) this.stop(runId);
  }
  /**
   * Closing the runtime: stops every child of every run, detached and kept ones included, and waits
   * up to `budgetMs` for them to record how they ended. A child that ignores its stop is left to
   * the next start's recovery, so closing never hangs on it.
   */
  async stopAll(budgetMs = CHILD_STOP_BUDGET_MS): Promise<void> {
    for (const runId of this.families.keys()) this.stop(runId);
    const settled = Promise.allSettled([...this.everyChild()].map((entry) => entry.done.promise));
    let timer: NodeJS.Timeout | undefined;
    const expired = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, budgetMs);
    });
    await Promise.race([settled, expired]);
    clearTimeout(timer);
  }
  /** Detached children of every run that have not finished: the ones the user's cap counts. */
  private *everyChild(): Iterable<ChildEntry> {
    for (const family of new Set([...this.families.values(), ...this.retained.values()]))
      yield* family.children.values();
  }
  private detachedRunning(): number {
    let running = 0;
    for (const family of this.families.values())
      for (const entry of family.children.values())
        if (entry.detached === true && entry.snapshot.lifecycle !== "terminal") running++;
    return running;
  }
  /** Remembers a run's children that a later turn may revive; the oldest finished ones go past the cap. */
  private keep(family: Family): void {
    for (const [id, entry] of family.children)
      if (!entry.worktree) {
        this.retained.delete(id);
        this.retained.set(id, family);
      }
    for (const [id, held] of this.retained) {
      if (this.retained.size <= RETAINED_MAX) break;
      if (held.children.get(id)?.snapshot.lifecycle !== "terminal") continue;
      this.retained.delete(id);
      if ([...this.retained.values()].includes(held)) continue;
      this.families.delete(held.ref.execution.runId);
      this.input.release?.(held.ref.execution.runId);
    }
  }
  /** Whether a run still has children kept for a later turn, so its parent context must stay. */
  retains(runId: string): boolean {
    return [...this.retained.values()].some((family) => family.ref.execution.runId === runId);
  }
  /**
   * Waits for the run's own children to end (detached ones keep working); resolves to how many
   * background children were still working, whose results the turn has not seen.
   */
  async join(runId: string): Promise<number> {
    const family = this.families.get(runId);
    if (!family) return 0;
    const late = backgroundRunning(family);
    await this.arbitration;
    family.accepting = false;
    const waited = [...family.children.values()].filter((entry) => entry.detached !== true);
    await Promise.all(waited.map((entry) => entry.done.promise));
    // A worktree nobody applied is dropped with its family, unless the user keeps them all.
    if (!this.input.worktrees?.keepAll)
      await Promise.all(waited.map((entry) => dropWorktree(this.input, entry).catch(() => {})));
    if (waited.some((entry) => entry.snapshot.retirement !== "quiescent")) {
      this.input.release?.(runId);
      throw new Error("child family retirement is unknown; reconciliation required");
    }
    this.keep(family);
    if (!this.retains(runId)) {
      this.families.delete(runId);
      this.input.release?.(runId);
    }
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
