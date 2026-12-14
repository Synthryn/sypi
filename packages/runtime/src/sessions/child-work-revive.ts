import { randomUUID } from "node:crypto";
import type { ChildWorkRef, ChildWorkSnapshot } from "../../../protocol/src/child-work-contract.ts";
import { EffectRefusal } from "../plugins/effects.ts";
import { DEFAULT_CHILD_SETTINGS } from "../service/application/child-work-policy.ts";
import { withApprovedModels } from "../service/application/child-delegation-policy.ts";
import type { ChildEntry, ChildWorkHost, Family } from "./child-work-types.ts";

/** What a revived agent is asked when the person pressed Revive without writing anything. */
export const REVIVE_PROMPT = "Continue where you stopped, and finish the task you were given.";

/**
 * Resumes a finished or stopped child as a new child record: a new admission of the same child
 * session, so its saved transcript is its history, under the role (model, tools, grants) it was first admitted with. It
 * runs detached, counts against the user's detached cap, and its result is delivered when it ends,
 * unless `awaited`: then the caller waits for it, it ends with the turn and nothing is delivered.
 */
export async function reviveChild(
  host: ChildWorkHost,
  family: Family,
  entry: ChildEntry,
  text: string | undefined,
  awaited = false,
): Promise<ChildWorkSnapshot> {
  const delegation = withApprovedModels(
    (host.input.settings?.() ?? DEFAULT_CHILD_SETTINGS).delegation,
    family.approved,
  );
  if (!delegation.revive)
    throw new EffectRefusal("not-authorized", "reviving agents is off (subagents.revive)");
  const { snapshot } = entry;
  if (snapshot.lifecycle !== "terminal")
    throw new EffectRefusal("revision-conflict", "the agent is still working");
  if (snapshot.retirement !== "quiescent")
    throw new EffectRefusal("revision-conflict", "the agent did not retire cleanly");
  if (entry.worktree)
    throw new EffectRefusal("not-authorized", "an isolated agent cannot be revived");
  if (!awaited && host.detachedRunning() >= Math.max(delegation.maxDetached, 1))
    throw new EffectRefusal(
      "limit-exceeded",
      `detached agents are limited to ${Math.max(delegation.maxDetached, 1)} at once (subagents.maxDetached)`,
    );
  const sessionId = snapshot.child.identity.sessionId;
  for (const other of family.children.values())
    if (other.snapshot.child.identity.sessionId === sessionId && other !== entry) {
      if (other.snapshot.lifecycle !== "terminal")
        throw new EffectRefusal("revision-conflict", "the agent is already revived and working");
    }
  const attempt: ChildWorkRef = {
    identity: snapshot.child.identity,
    submissionId: randomUUID(),
    execution: { ...snapshot.child.execution, runId: randomUUID() },
  };
  const fresh: ChildWorkSnapshot = {
    ...snapshot,
    child: attempt,
    version: "1",
    lifecycle: "queued",
    outcome: null,
    retirement: "active",
    result: null,
  };
  delete (fresh as { handoffs?: unknown }).handoffs;
  const key = `revive:${attempt.execution.runId}`;
  host.childRuns.add(attempt.execution.runId);
  const admitted = await (
    await host.input.ownerOf(family.parent)
  ).admitChild({
    parent: family.parent,
    role: snapshot.role,
    ...(entry.compaction === undefined ? {} : { contextOverride: entry.compaction }),
    scope: {
      identity: attempt.identity,
      clientId: "host-child",
      submissionId: attempt.submissionId,
    },
    message: {
      text: `[Follow-up from the person or the agent that started you; not an approval]\n${text ?? REVIVE_PROMPT}`,
    },
    record: { key, fingerprint: "revive", snapshot: fresh },
  });
  let resolve!: () => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<void>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  promise.catch(() => {});
  const revived: ChildEntry = {
    snapshot: fresh,
    admitted,
    controller: new AbortController(),
    attempted: new Set<string>(),
    done: { promise, resolve, reject },
    ...(entry.compaction === undefined ? {} : { compaction: entry.compaction }),
    ...(awaited ? {} : { detached: true as const }),
  };
  family.children.set(attempt.execution.runId, revived);
  family.keys.set(key, { fingerprint: "revive", entry: revived });
  family.stopping = false;
  host.input.publish(fresh);
  host.promote(family);
  return fresh;
}
