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
}
export interface ChildCaller {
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
      config: resolveChildWork(
        parent.admission.profile.profile.sections.pluginConfiguration.values["hostChildWork"],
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
      const role = this.roles(effect.parentRunId, caller).roles.find(
        (candidate) =>
          candidate.roleId === effect.roleId &&
          candidate.revision === effect.expectedRoleBindingRevision,
      );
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
      const admitted = await this.input.runtime.admitChild({
        parent: family.parent,
        role,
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
              if (candidate === entry.snapshot.role)
                return this.input.execute(entry.admitted, candidate, entry.controller.signal);
              const retry = await this.readmit(family, entry, candidate);
              await this.moveQueue(retry, "running");
              const attempted = await this.input.execute(retry, candidate, entry.controller.signal);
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
    if ([...family.children.values()].some((entry) => entry.snapshot.retirement !== "quiescent"))
      throw new Error("child family retirement is unknown; reconciliation required");
    this.families.delete(runId);
  }
}
