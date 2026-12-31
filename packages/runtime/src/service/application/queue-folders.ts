import type { EventHistoryIdentity } from "../../../../protocol/src/event-contract.ts";
import type { RuntimeContext } from "./context.ts";
import { admittedFolder, folderShowing } from "./folder-owners.ts";
import type { PrivateRuntimeSnapshot } from "./types.ts";

type QueueSnapshot = NonNullable<PrivateRuntimeSnapshot["queue"]>;

/** Who may enqueue in one folder. A folder nobody set runs first come, first served. */
export interface QueuePolicy {
  readonly mode: "fifo" | "single-controller";
  readonly controller: string | null;
}

const FIFO: QueuePolicy = { mode: "fifo", controller: null };

export function queuePolicyOf(ctx: RuntimeContext, folder: string): QueuePolicy {
  return ctx.queuePolicies.get(folder) ?? FIFO;
}

/**
 * The queue of every folder, each part marked with its folder, so a window gets only its own
 * folder's part. A replayed change keeps the policies it was published with.
 */
export interface WholeQueue {
  readonly snapshot: Omit<QueueSnapshot, "mode" | "controller">;
  /** The folder of each row, in row order. */
  readonly rowFolders: readonly string[];
  /** The folder of each session the paused sessions and approvals name. */
  readonly sessionFolders: ReadonlyMap<string, string>;
  readonly policies: ReadonlyMap<string, QueuePolicy>;
}

/**
 * The folder a session works in: the one its queued messages were admitted in, else the one it
 * recorded, else its parent's for a subagent, else the launch folder.
 */
export function sessionFolder(ctx: RuntimeContext, sessionId: string): string {
  const seen = new Set<string>();
  for (let id: string | undefined = sessionId; id !== undefined && !seen.has(id);) {
    seen.add(id);
    for (const receipts of [ctx.visibleQueue, ctx.recentTerminal])
      for (const receipt of receipts.values())
        if (receipt.scope.identity.sessionId === id)
          return admittedFolder(ctx, receipt.enqueue.frozenSelection);
    const session = ctx.sessions.get(id);
    if (session) return folderShowing(ctx, session).identity;
    const parentOf: string = id;
    id = [...ctx.childSnapshots.values()].find(
      (snapshot) => snapshot.child.identity.sessionId === parentOf,
    )?.parent.identity.sessionId;
  }
  return ctx.launchWorkspace.identity;
}

/** The part of the queue a window of `folder` sees; `known` tells of a session whether it may. */
export function folderPart(
  whole: WholeQueue,
  folder: string,
  known: (sessionId: string) => boolean,
): QueueSnapshot {
  const { snapshot, rowFolders, sessionFolders, policies } = whole;
  const here = (identity: EventHistoryIdentity | undefined) =>
    identity !== undefined &&
    sessionFolders.get(identity.sessionId) === folder &&
    known(identity.sessionId);
  return {
    ...snapshot,
    ...(policies.get(folder) ?? FIFO),
    pausedSessions: snapshot.pausedSessions.filter(here),
    approvals: snapshot.approvals.filter((approval) => here(approval.scope.identity)),
    waitingApprovals: snapshot.waitingApprovals.filter((waiting) => here(waiting.identity)),
    rows: snapshot.rows.filter(
      (row, index) => rowFolders[index] === folder && known(row.scope.identity.sessionId),
    ),
  };
}
