import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type {
  ChildWorkEffect,
  ChildWorkRef,
  ChildWorkSnapshot,
} from "../../../protocol/src/child-work-contract.ts";
import { ALL_TIERS } from "../../../protocol/src/model-controls.ts";
import { EffectRefusal } from "../plugins/effects.ts";
import { DEFAULT_CHILD_SETTINGS } from "../service/application/child-work-policy.ts";
import {
  pickSpawnModel,
  withApprovedModels,
} from "../service/application/child-delegation-policy.ts";
import { backgroundRunning } from "./child-background.ts";
import { followedRole, withFollowedRole } from "../profiles/model-roles.ts";
import { WorktreeError, type ChildWorktree } from "./child-worktree.ts";
import type {
  Admitted,
  ChildCaller,
  ChildEntry,
  ChildWorkHost,
  ChildWorkOwnerOptions,
} from "./child-work-types.ts";

export async function startChild(
  host: ChildWorkHost,
  effect: Extract<ChildWorkEffect, { kind: "child.start" }>,
  caller: ChildCaller,
  assertCurrent: () => void,
): Promise<ChildWorkSnapshot> {
  assertCurrent();
  const family = host.family(effect.parentRunId);
  const found = host
    .roles(effect.parentRunId, caller)
    .roles.find(
      (candidate) =>
        candidate.roleId === effect.roleId &&
        candidate.revision === effect.expectedRoleBindingRevision,
    );
  const offeredRole =
    found && withFollowedRole(found, host.input.roleModel?.(family.parent, followedRole(found)));
  if (!offeredRole)
    throw new EffectRefusal("not-authorized", "child role was not offered to this contribution");
  const delegation = withApprovedModels(
    (host.input.settings?.() ?? DEFAULT_CHILD_SETTINGS).delegation,
    family.approved,
  );
  // The model and effort a spawn asks for come only from the user's approved list, under the cap.
  const picked = pickSpawnModel(delegation, effect, {
    load: (ref, strategy) =>
      [...host.everyChild()].filter(
        (entry) =>
          entry.snapshot.role.credentialReference === ref.credentialReference &&
          entry.snapshot.role.modelReference === ref.modelReference &&
          (strategy === "round-robin" || entry.snapshot.lifecycle !== "terminal"),
      ).length,
    // An account whose binding is gone (signed out) is skipped, as in account routing.
    usable: (ref) => {
      try {
        host.input.validateRole?.({ ...offeredRole, ...ref, effort: effect.effort ?? null });
        return true;
      } catch {
        return false;
      }
    },
  });
  if ("refusal" in picked) throw new EffectRefusal("not-authorized", picked.refusal);
  if (effect.serviceTier !== undefined && !ALL_TIERS.includes(effect.serviceTier))
    throw new EffectRefusal(
      "not-authorized",
      `service tier ${effect.serviceTier} is unknown (one of ${ALL_TIERS.join(", ")})`,
    );
  const role = picked.binding
    ? { ...offeredRole, ...picked.binding, effort: picked.effort ?? null }
    : offeredRole;
  if (effect.background === true && backgroundRunning(family) >= delegation.maxBackground)
    throw new EffectRefusal(
      "limit-exceeded",
      `background agents are limited to ${delegation.maxBackground} at once (subagents.maxBackground)`,
    );
  if (effect.detached === true) {
    if (delegation.maxDetached === 0)
      throw new EffectRefusal(
        "limit-exceeded",
        "detached agents are off (set subagents.maxDetached above 0)",
      );
    if (host.detachedRunning() >= delegation.maxDetached)
      throw new EffectRefusal(
        "limit-exceeded",
        `detached agents are limited to ${delegation.maxDetached} at once (subagents.maxDetached)`,
      );
  }
  const key = JSON.stringify([caller, effect.delegationKey]);
  const fingerprint = createHash("sha256").update(JSON.stringify(effect)).digest("hex");
  const previous = family.keys.get(key);
  if (previous) {
    if (previous.fingerprint !== fingerprint) throw new EffectRefusal("revision-conflict");
    return previous.entry.snapshot;
  }
  if (family.revision !== effect.expectedContextRevision)
    throw new EffectRefusal("revision-conflict");
  if (role.tools.some((target) => !family.tools.some((offer) => isDeepStrictEqual(offer, target))))
    throw new EffectRefusal("not-authorized", "child tools exceed original parent authority");
  host.input.validateRole?.(role);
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
    if (!host.input.worktrees || host.input.settings?.().isolation === false)
      throw new EffectRefusal("unavailable", "worktree isolation is not available");
    tree = await host.input.worktrees
      .create(child.execution.runId, host.input.folderOf(family.parent))
      .catch((error: unknown) => {
        throw new EffectRefusal(
          "unavailable",
          `worktree isolation failed: ${String(error instanceof Error ? error.message : error).slice(0, 300)}`,
        );
      });
  }
  let admitted: Admitted;
  try {
    admitted = await (
      await host.input.ownerOf(family.parent)
    ).admitChild({
      parent: family.parent,
      role,
      ...(effect.compaction === undefined ? {} : { contextOverride: effect.compaction }),
      ...(tree ? { workspaceRoot: tree.root } : {}),
      ...(tree && delegation.isolatedCommands === "ask" ? { isolatedCommands: true } : {}),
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
    if (tree) await host.input.worktrees?.remove(tree).catch(() => {});
    throw error;
  }
  let resolveDone!: () => void;
  let rejectDone!: (reason: unknown) => void;
  const promise = new Promise<void>((resolve, reject) => {
    resolveDone = resolve;
    rejectDone = reject;
  });
  // Nobody may join a detached child, and its last journal write can fail once the runtime closes.
  promise.catch(() => {});
  const entry: ChildEntry = {
    snapshot,
    admitted,
    controller: new AbortController(),
    attempted: new Set<string>(),
    done: { promise, resolve: resolveDone, reject: rejectDone },
    ...(tree ? { worktree: { tree, state: "active" as const } } : {}),
    ...(effect.background === true ? { background: true } : {}),
    ...(effect.serviceTier === undefined ? {} : { serviceTier: effect.serviceTier }),
    ...(effect.compaction === undefined ? {} : { compaction: effect.compaction }),
    ...(effect.detached === true ? { detached: true } : {}),
  };
  family.children.set(child.execution.runId, entry);
  family.keys.set(key, { fingerprint, entry });
  host.childRuns.add(child.execution.runId);
  host.input.publish(snapshot);
  // Stop fences synchronously even while the SQLite admission ACK is pending.
  if (family.stopping) entry.controller.abort();
  host.promote(family);
  return snapshot;
}

/** Removes an isolated child's worktree once; a worktree already applied or discarded is left alone. */
export async function dropWorktree(input: ChildWorkOwnerOptions, entry: ChildEntry): Promise<void> {
  const held = entry.worktree;
  if (!held || held.state !== "active" || !input.worktrees) return;
  held.state = "discarded";
  await input.worktrees.remove(held.tree);
}

/** What an isolated child changed, then Apply (merge into the workspace) or Discard; both end its worktree. */
export async function worktreeAction(
  host: ChildWorkHost,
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
  assertCurrent();
  const entry = host.family(effect.parentRunId).children.get(effect.childRunId);
  // The package that started the child may act on it from another of its own tools (Apply).
  if (
    !entry ||
    entry.snapshot.role.origin !== caller.origin ||
    entry.snapshot.role.packageId !== caller.packageId
  )
    throw new EffectRefusal("not-authorized");
  const { snapshot } = entry;
  const held = entry.worktree;
  const worktrees = host.input.worktrees;
  if (!held || !worktrees)
    throw new EffectRefusal("not-authorized", "child has no isolated worktree");
  if (snapshot.lifecycle !== "terminal" || snapshot.retirement !== "quiescent")
    throw new EffectRefusal("revision-conflict", "child is still working");
  const report = (diff: { files: readonly string[]; stat: string; patch: string }) => ({
    state: held.state,
    branch: held.tree.branch,
    ...diff,
  });
  if (held.state !== "active") return report({ files: [], stat: "", patch: "", ...held.applied });
  try {
    if (effect.action === "diff") return report(await worktrees.diff(held.tree));
    if (effect.action === "discard") {
      await dropWorktree(host.input, entry);
      return report({ files: [], stat: "", patch: "" });
    }
    assertCurrent();
    const diff = await worktrees.apply(held.tree);
    held.state = "applied";
    await worktrees.remove(held.tree);
    return report(diff);
  } catch (error) {
    if (error instanceof WorktreeError) throw new EffectRefusal("revision-conflict", error.message);
    throw error;
  }
}
