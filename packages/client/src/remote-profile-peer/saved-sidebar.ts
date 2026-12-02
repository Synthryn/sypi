import { encodeRpcRequest, parseRpcEnvelope } from "../../../protocol/src/rpc-envelope.ts";
import { replayEventProjection } from "../../../protocol/src/event-projection.ts";
import { parsePrivateSavedSidebarRead } from "../../../runtime/src/profiles/drafts/saved-sidebar.ts";
import type { RemoteWorkspaceSnapshot } from "../remote-profile-peer.ts";
import { type SavedDemand, StaleProfileReply, settleSavedDemand } from "./peer-state.ts";
import { resultObject, text } from "./wire.ts";
import type { PeerContext } from "./peer-context.ts";

export function installSavedSidebar(ctx: PeerContext): void {
  ctx.acceptSaved = acceptSaved;
  ctx.foreground = foreground;
  ctx.refreshSavedSidebar = refreshSavedSidebar;

  function acceptSaved(
    snapshot: Record<string, unknown>,
    profileId: string,
    cut: { generation: number; order: number } | undefined,
  ): RemoteWorkspaceSnapshot["savedSidebar"] {
    let saved: RemoteWorkspaceSnapshot["savedSidebar"] = {
      status: "unavailable",
      reason: "producer-unavailable",
    };
    // A stale fragment must not invalidate an otherwise valid foreground workspace reply.
    if (!cut || cut.generation !== ctx.savedGeneration || cut.order !== ctx.savedReadOrder)
      return saved;
    if (Object.hasOwn(snapshot, "savedSidebar")) {
      const checked = parsePrivateSavedSidebarRead(snapshot["savedSidebar"], profileId);
      saved = { status: "unavailable", reason: "invalid-producer-response" };
      if (checked && !ctx.bootstrapOverflow) {
        if (!ctx.savedProducer) {
          const noticeSequence = ctx.deferredSavedNotices.get(checked.producer.epoch) ?? 0;
          ctx.deferredSavedNotices.clear();
          ctx.savedProducer = {
            epoch: checked.producer.epoch,
            sequence: Math.max(noticeSequence, checked.producer.sequence),
          };
          if (noticeSequence > checked.producer.sequence) {
            ctx.invalidateSaved();
            queueMicrotask(() => {
              if (!ctx.disconnected) ctx.announceSaved();
            });
          } else saved = checked;
        } else if (
          checked.producer.epoch === ctx.savedProducer.epoch &&
          checked.producer.sequence >= ctx.savedProducer.sequence
        ) {
          ctx.savedProducer = checked.producer;
          saved = checked;
        }
      }
    }
    ctx.savedSidebar.delete(profileId);
    if ("producer" in saved) ctx.savedSidebar.set(profileId, saved);
    return saved;
  }

  async function foreground<T>(operation: () => Promise<T>): Promise<T> {
    ctx.foregroundPending++;
    try {
      return await operation();
    } finally {
      ctx.foregroundPending--;
      startSavedDemand();
    }
  }

  async function readSaved(demand: SavedDemand): Promise<void> {
    const owner = demand.owner;
    const demandGeneration = ctx.savedDemandGeneration;
    const epoch = ctx.peerEpoch;
    const workspaceCut = ctx.workspaceIssued;
    const profileCut = ctx.issued.get(owner.profileId);
    const profileEpoch = ctx.epochs.get(owner.profileId) ?? 0;
    const cut = { generation: ctx.savedGeneration, order: ++ctx.savedReadOrder };
    const currentCut = (): boolean =>
      demand.waiters.size > 0 &&
      !ctx.disconnected &&
      demandGeneration === ctx.savedDemandGeneration &&
      epoch === ctx.peerEpoch &&
      workspaceCut === ctx.workspaceIssued &&
      profileCut === ctx.issued.get(owner.profileId) &&
      profileEpoch === (ctx.epochs.get(owner.profileId) ?? 0) &&
      cut.generation === ctx.savedGeneration &&
      cut.order === ctx.savedReadOrder;
    demand.isCurrent = currentCut;
    const id = `profile-${++ctx.requestNumber}`;
    if (ctx.bootstrapOverflow) {
      ctx.bootstrapOverflow = false;
      ctx.deferredSavedNotices.clear();
    }
    let frame: Uint8Array;
    try {
      frame = await ctx.connection.sendFrame(encodeRpcRequest("client.runtime.open", id, {}));
    } catch {
      if (!currentCut()) throw new StaleProfileReply();
      ctx.savedSidebar.delete(owner.profileId);
      throw new Error("private runtime workspace unavailable");
    }
    if (!currentCut()) throw new StaleProfileReply();
    const envelope = parseRpcEnvelope(frame);
    if (envelope.kind !== "response" || envelope.id !== id)
      throw new Error("private runtime returned a mismatched saved sidebar response");
    if ("error" in envelope) {
      ctx.savedSidebar.delete(owner.profileId);
      throw new Error("private runtime workspace unavailable");
    }
    const snapshot = resultObject(envelope.result);
    const profile = resultObject(snapshot["profile"]);
    const session = resultObject(snapshot["session"]);
    if (profile["id"] !== owner.profileId || !text(snapshot["frame"]))
      throw new StaleProfileReply();
    const replay = replayEventProjection(new TextEncoder().encode(snapshot["frame"]), []);
    if (
      replay.status !== "applied" ||
      replay.projection.identity.sessionId !== session["id"] ||
      replay.projection.identity.runtimeId !== owner.runtimeId
    )
      throw new StaleProfileReply();
    if (!currentCut()) throw new StaleProfileReply();
    acceptSaved(snapshot, owner.profileId, cut);
  }

  function startSavedDemand(): void {
    if (ctx.disconnected || ctx.foregroundPending || ctx.savedActive || !ctx.savedDemand) return;
    const demand = ctx.savedDemand;
    ctx.savedDemand = undefined;
    ctx.savedActive = demand;
    const finish = (): void => {
      delete demand.isCurrent;
      if (ctx.savedActive === demand) ctx.savedActive = undefined;
      startSavedDemand();
    };
    void readSaved(demand).then(
      () => {
        settleSavedDemand(demand);
        finish();
        return undefined;
      },
      (cause: unknown) => {
        settleSavedDemand(demand, cause);
        finish();
        return undefined;
      },
    );
  }

  function refreshSavedSidebar(owner: SavedDemand["owner"], signal?: AbortSignal): Promise<void> {
    if (ctx.disconnected) return Promise.reject(new StaleProfileReply());
    if (signal?.aborted)
      return Promise.reject(new DOMException("Saved sidebar demand withdrawn", "AbortError"));
    const queued = ctx.savedDemand;
    const matchingQueued =
      queued &&
      queued.owner.runtimeId === owner.runtimeId &&
      queued.owner.profileId === owner.profileId
        ? queued
        : undefined;
    const matchingActive =
      !queued &&
      ctx.savedActive?.owner.runtimeId === owner.runtimeId &&
      ctx.savedActive.owner.profileId === owner.profileId &&
      ctx.savedActive.isCurrent?.()
        ? ctx.savedActive
        : undefined;
    const shared = matchingQueued ?? matchingActive;
    const demand: SavedDemand = shared ?? { owner: { ...owner }, waiters: new Set() };
    if (!shared) {
      ctx.savedDemandGeneration++;
      if (queued) settleSavedDemand(queued, new StaleProfileReply());
      ctx.savedDemand = demand;
    }
    const promise = new Promise<void>((resolve, reject) => {
      let settled = false;
      const abort = (): void => {
        waiter.settle(new DOMException("Saved sidebar demand withdrawn", "AbortError"));
        if (ctx.savedDemand === demand && demand.waiters.size === 0) ctx.savedDemand = undefined;
      };
      const waiter = {
        settle(cause?: unknown): void {
          if (settled) return;
          settled = true;
          signal?.removeEventListener("abort", abort);
          demand.waiters.delete(waiter);
          if (cause === undefined) resolve();
          else reject(cause);
        },
      };
      demand.waiters.add(waiter);
      signal?.addEventListener("abort", abort, { once: true });
      if (signal?.aborted) abort();
    });
    startSavedDemand();
    return promise;
  }
}
