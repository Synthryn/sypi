import { randomUUID } from "node:crypto";
import type {
  ChildModelRef,
  ChildRoleBinding,
  ChildServedModel,
  ChildWorkRef,
  ChildWorkSnapshot,
} from "../../../protocol/src/child-work-contract.ts";
import { DEFAULT_CHILD_SETTINGS } from "../service/application/child-work-policy.ts";
import { keyOf, runChain } from "./child-fallback.ts";
import type { Admitted, ChildEntry, ChildWorkHost, Family } from "./child-work-types.ts";
import type { ChildExecutionOutcome } from "./child-work.ts";

async function moveQueue(
  host: ChildWorkHost,
  admitted: Admitted,
  state: "running" | "completed" | "failed",
): Promise<void> {
  const receipt = await host.input.journal.readQueue(admitted.admission.scope);
  if (!receipt) throw new Error("child queue receipt is unavailable");
  await host.input.journal.transitionQueue({
    scope: receipt.scope,
    expectedVersion: receipt.version,
    state,
  });
}
/** Stores and publishes a running child's progress (which model serves it now). */
async function record(
  host: ChildWorkHost,
  entry: ChildEntry,
  patch: Partial<ChildWorkSnapshot>,
): Promise<void> {
  const version = entry.snapshot.version;
  entry.snapshot = await host.input.journal.children.update(
    { ...entry.snapshot, ...patch, version: String(BigInt(version) + 1n) },
    version,
  );
  host.input.publish(entry.snapshot);
}
/**
 * A failed attempt's submission is terminal, so a fallback runs as a fresh admission and
 * submission of the same child session, on the fallback's provider binding.
 */
async function readmit(
  host: ChildWorkHost,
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
  host.childRuns.add(child.execution.runId);
  return (await host.input.ownerOf(family.parent)).admitChild({
    parent: family.parent,
    role: snapshot.role,
    binding,
    ...(entry.compaction === undefined ? {} : { contextOverride: entry.compaction }),
    ...(entry.worktree ? { workspaceRoot: entry.worktree.tree.root } : {}),
    ...(entry.worktree &&
    (host.input.settings?.() ?? DEFAULT_CHILD_SETTINGS).delegation.isolatedCommands === "ask"
      ? { isolatedCommands: true }
      : {}),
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
/**
 * Merges a completed isolated child's changes into the workspace, as Apply would, without a
 * request. A change that does not apply leaves the worktree for the person or the parent to settle.
 */
async function applyFinished(host: ChildWorkHost, entry: ChildEntry): Promise<void> {
  const held = entry.worktree;
  const { worktrees } = host.input;
  if (!held || !worktrees) return;
  await host.serialize(async () => {
    if (held.state !== "active") return;
    try {
      const diff = await worktrees.apply(held.tree);
      held.state = "applied";
      held.applied = { files: diff.files, stat: diff.stat };
      await worktrees.remove(held.tree);
    } catch {
      // The worktree stays active; Apply from the parent reports why it did not merge.
    }
  });
}
export async function executeChild(
  host: ChildWorkHost,
  family: Family,
  entry: ChildEntry,
): Promise<void> {
  const { journal } = host.input;
  const limit = host.input.settings?.().maxRuntimeMs ?? 0;
  // The longest run is a stop of this child alone, the same as the person's Stop.
  const timer = limit > 0 ? setTimeout(() => entry.controller.abort(), limit) : undefined;
  try {
    const previousVersion = entry.snapshot.version;
    entry.snapshot = await journal.children.update(
      { ...entry.snapshot, version: String(BigInt(previousVersion) + 1n) },
      previousVersion,
    );
    host.input.publish(entry.snapshot);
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
        const chain = host.input.fallbacks?.()?.[roleId] ?? family.config.fallbacks?.[roleId] ?? [];
        const chained = await runChain({
          role: entry.snapshot.role,
          fallbacks: chain,
          signal: entry.controller.signal,
          ...(host.input.validateRole === undefined ? {} : { validate: host.input.validateRole }),
          onFallback: (model, fellBackFrom) =>
            record(host, entry, { served: { model, fellBackFrom } }),
          take: (base, tried) => {
            const { pending } = entry;
            if (pending === undefined || pending.used) return undefined;
            const picked = { ...base, ...pending.binding, effort: pending.effort };
            if (tried(picked)) return undefined;
            pending.used = true;
            return picked;
          },
          attempt: async (use) => {
            entry.current = use;
            entry.attempted.add(keyOf(use));
            if (use === entry.snapshot.role)
              return host.input.execute(
                entry.admitted,
                use,
                entry.controller.signal,
                entry.serviceTier,
              );
            const retry = await readmit(host, family, entry, use);
            await moveQueue(host, retry, "running");
            const attempted = await host.input.execute(
              retry,
              use,
              entry.controller.signal,
              entry.serviceTier,
            );
            await moveQueue(
              host,
              retry,
              attempted.outcome === "completed" ? "completed" : "failed",
            );
            return attempted;
          },
        });
        served = chain.length > 0 || entry.pending?.used ? chained.served : undefined;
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
    host.input.publish(entry.snapshot);
    if (
      outcome.outcome === "completed" &&
      outcome.retirement === "quiescent" &&
      host.input.settings?.().autoApply === true
    )
      await applyFinished(host, entry);
    if (entry.background === true || entry.detached === true) host.input.deliver?.(entry.snapshot);
    entry.done.resolve();
    if (entry.snapshot.retirement !== "quiescent") host.stop(family.ref.execution.runId);
  } finally {
    clearTimeout(timer);
    if (entry.snapshot.retirement === "quiescent") {
      family.active--;
      host.promote(family);
    }
  }
}
/** The model and effort chosen for the next attempt, laid over `candidate`; `undefined` once taken or when none was chosen. */
export function pendingRole(
  entry: ChildEntry,
  candidate: ChildRoleBinding,
): ChildRoleBinding | undefined {
  return entry.pending === undefined || entry.pending.used
    ? undefined
    : { ...candidate, ...entry.pending.binding, effort: entry.pending.effort };
}
