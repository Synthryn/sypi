import { INTERFACE_CLIENT_PREFIX } from "../../../../protocol/src/private-stream.ts";
import { encodeRpcNotification, parseRpcEnvelope } from "../../../../protocol/src/rpc-envelope.ts";
import {
  parseControlFrame,
  type ControlObject,
  type ControlValue,
} from "../../../../protocol/src/session-contract.ts";
import { isRecord } from "../../../../protocol/src/value-guards.ts";
import type {
  JournalQueueReceipt,
  JournalScope,
  JournalApprovalReceipt,
} from "../../storage/journal.ts";
import { issueClientSelectionToken } from "../../sessions/client-submit.ts";
import { ChangeNotifyingMap, type SessionContext, CLIENT_ID } from "./runtime-state.ts";
import type { PrivateRuntimeSnapshot } from "./types.ts";
import {
  optionalModel,
  providerBindingForReferences,
  providerBindingIdentity,
  providerBindingFor,
} from "./provider-binding.ts";
import { controlValue, digest, asJsonFrame, notify } from "./rpc-frames.ts";
import { admitForSession, initialSession, pauseKey, appendEvent } from "./session-state.ts";
import { taskLine } from "../../../../protocol/src/child-work-contract.ts";
import { childProgress } from "./child-progress.ts";
import { childInWindow } from "./child-scope.ts";
import { folderPart, sessionFolder, type WholeQueue } from "./queue-folders.ts";
import { admittedFolder } from "./folder-owners.ts";
import type { RuntimeContext } from "./context.ts";
import { leftForGood } from "./left-private.ts";
import { knownTo, privateSubject } from "./private-work.ts";
import { isDiskFull, onWaitingForSpace, onceSpaceReturns } from "../../storage/full-disk.ts";

type QueueSnapshot = NonNullable<PrivateRuntimeSnapshot["queue"]>;

// Provider capacity is global even though foreground ordering is per session.
const MAX_ACTIVE_SESSIONS = 1;
export function queueRow(receipt: JournalQueueReceipt) {
  return {
    scope: receipt.scope,
    admissionSequence: receipt.admissionSequence,
    state: receipt.state,
    version: receipt.version,
    profileId: receipt.enqueue.profileId,
    text:
      isRecord(receipt.enqueue.message) && typeof receipt.enqueue.message["text"] === "string"
        ? receipt.enqueue.message["text"].slice(0, 200)
        : "",
  };
}

const runs = (row: { readonly state: string }) => row.state === "running";
/** Whether a message of this part would start, were it not for a run the part does not show. */
const waitsForOthers = (whole: WholeQueue, part: QueueSnapshot): boolean =>
  part.rows.some((row) => row.state === "queued" && row.held !== true) &&
  !part.rows.some(runs) &&
  whole.snapshot.rows.some(runs);

export function installQueue(ctx: RuntimeContext): void {
  ctx.serializeQueue = serializeQueue;
  ctx.queueSnapshot = queueSnapshot;
  ctx.queueFrame = queueFrame;
  ctx.fanout = fanout;
  ctx.fanoutOf = (sessionId) => (frame) => fanout(frame, sessionId);
  ctx.publishQueue = publishQueue;
  ctx.trustedSelection = trustedSelection;
  ctx.selectionToken = selectionToken;
  ctx.promoteQueue = promoteQueue;
  ctx.heldByPause = heldByPause;
  ctx.commitApproval = commitApproval;

  const queueFollowers = new Set<string>();
  ctx.queueFollowers = queueFollowers;
  const committedApprovals = new Map<string, JournalApprovalReceipt>();
  ctx.committedApprovals = committedApprovals;
  const approvalRecords = new ChangeNotifyingMap<
    string,
    {
      readonly scope: JournalScope;
      readonly session: SessionContext;
      readonly execution: SessionContext["execution"];
      readonly target: ControlValue;
      readonly settle: (decision: JournalApprovalReceipt["decision"]) => void;
      receipt?: JournalApprovalReceipt;
    }
  >(() => ctx.updateIdle());
  ctx.approvalRecords = approvalRecords;
  const queueReplay: { cursor: string; snapshot: WholeQueue }[] = [];
  ctx.queueReplay = queueReplay;
  function serializeQueue<T>(operation: () => Promise<T>): Promise<T> {
    const result = ctx.arbitration.then(async () => {
      ctx.queueLocked = true;
      try {
        return await operation();
      } finally {
        ctx.queueLocked = false;
        ctx.publishPluginEvents();
      }
    });
    ctx.arbitration = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
  /**
   * The queue as the window on `connectionId` sees it: its folder's messages, holds, approvals and
   * policy, and only subagents its session started. Of a private session only its own windows see any.
   */
  function queueSnapshot(connectionId: string): QueueSnapshot {
    return queueFor(wholeQueue(), connectionId);
  }
  function queueFor(whole: WholeQueue, connectionId: string): QueueSnapshot {
    const known = knownTo(ctx, connectionId);
    const part = folderPart(whole, ctx.workspaceOf(connectionId).identity, known);
    const folder = waitsForOthers(whole, part) ? { ...part, busyElsewhere: true as const } : part;
    // A waiting approval's target shows the call's arguments; only a controlling window sees it.
    const snapshot = ctx.controllingUsers.has(connectionId)
      ? folder
      : {
          ...folder,
          waitingApprovals: folder.waitingApprovals.map(({ approvalId, identity }) => ({
            approvalId,
            target: { approvalId },
            ...(identity === undefined ? {} : { identity }),
          })),
        };
    if (snapshot.children === undefined) return snapshot;
    return {
      ...snapshot,
      children: snapshot.children.filter((entry) => {
        const child = ctx.childSnapshots.get(entry.child.execution.runId);
        return child !== undefined && childInWindow(ctx, connectionId, child);
      }),
    };
  }
  function queueFrame(snapshot: WholeQueue, connectionId: string): Uint8Array {
    return encodeRpcNotification(
      "runtime.queue.changed",
      controlValue(queueFor(snapshot, connectionId)) as ControlObject,
    );
  }
  function wholeQueue(): WholeQueue {
    const receipts = [...ctx.visibleQueue.values(), ...ctx.recentTerminal.values()].toSorted(
      (a, b) => (BigInt(a.admissionSequence) < BigInt(b.admissionSequence) ? -1 : 1),
    );
    const pausedSessions = [...ctx.queuePauses.values()].map((pause) => pause.identity);
    const approvals = [...committedApprovals.values()];
    const waitingApprovals = [...approvalRecords].flatMap(([approvalId, entry]) =>
      entry.receipt ? [] : [{ approvalId, target: entry.target, identity: entry.scope.identity }],
    );
    const sessionFolders = new Map<string, string>();
    for (const { sessionId } of [
      ...pausedSessions,
      ...approvals.map((approval) => approval.scope.identity),
      ...waitingApprovals.map((waiting) => waiting.identity),
    ])
      if (!sessionFolders.has(sessionId))
        sessionFolders.set(sessionId, sessionFolder(ctx, sessionId));
    return {
      rowFolders: receipts.map((receipt) => admittedFolder(ctx, receipt.enqueue.frozenSelection)),
      sessionFolders,
      policies: new Map(ctx.queuePolicies),
      snapshot: wholeSnapshot(receipts, pausedSessions, approvals, waitingApprovals),
    };
  }
  function wholeSnapshot(
    receipts: readonly JournalQueueReceipt[],
    pausedSessions: WholeQueue["snapshot"]["pausedSessions"],
    approvals: WholeQueue["snapshot"]["approvals"],
    waitingApprovals: WholeQueue["snapshot"]["waitingApprovals"],
  ): WholeQueue["snapshot"] {
    return {
      epoch: ctx.queueEpoch,
      cursor: ctx.queueCursor.toString(),
      providerCapacity: 1,
      pausedSessions,
      approvals,
      waitingApprovals,
      children: [...ctx.childSnapshots.values()].map((snapshot) => {
        const { child, parent, role, lifecycle, outcome, retirement, result, handoffs, served } =
          snapshot;
        return {
          child,
          parent,
          roleLabel: role.label,
          ...(snapshot.task === undefined
            ? {}
            : { task: taskLine(ctx.redactor.text("transcript", snapshot.task)) }),
          // The binding reference is opaque (`credential-<id>:<digest>`); a client names the model.
          ...optionalModel(
            providerBindingForReferences(
              role.credentialReference,
              role.modelReference,
              ctx.providers,
            ),
          ),
          lifecycle,
          outcome,
          retirement,
          handoff: handoffs?.length ? "accepted" : result ? "available" : null,
          ...(ctx.childWork.isolated(child.execution.runId) ? { isolated: true } : {}),
          ...(served === undefined ? {} : { served }),
          ...(lifecycle === "terminal" || !ctx.childIntents.has(child.identity.sessionId)
            ? {}
            : { intent: ctx.childIntents.get(child.identity.sessionId) ?? "" }),
          ...(result === null ? {} : { resultText: result.text.slice(0, 16384) }),
          ...ctx.childUsage.field(child.identity.sessionId),
          ...childProgress(ctx, snapshot),
        };
      }),
      rows: receipts.map((receipt) => {
        const entry = ctx.queue.get(JSON.stringify(receipt.scope));
        const held = receipt.state === "queued" && entry !== undefined && heldByPause(entry);
        return {
          ...queueRow(receipt),
          ...(held ? { held } : {}),
        };
      }),
    };
  }
  /** Prompts that show a call's arguments go only to windows that control the session. */
  const CONTROLLER_ONLY = /^runtime\.(?:\w+\.)*(?:approval|consent)\.(?:pending|resolved)$/u;
  function fanout(frame: Uint8Array, of?: string): boolean {
    let sent = false;
    const notice = parseRpcEnvelope(frame);
    const about = noticeSession(notice);
    const subject =
      of ??
      about ??
      (notice.kind === "notification" ? privateSubject(ctx, notice.params) : undefined);
    const controllerOnly = notice.kind === "notification" && CONTROLLER_ONLY.test(notice.method);
    // A session snapshot carries the queue its origin window sees; each window gets its own folder's.
    const whole =
      notice.kind === "notification" &&
      isRecord(notice.params) &&
      isRecord(notice.params["snapshot"]) &&
      isRecord(notice.params["snapshot"]["queue"])
        ? wholeQueue()
        : undefined;
    for (const [connectionId, send] of ctx.savedNoticeChannels) {
      const controller = ctx.controllingUsers.has(connectionId);
      if (controllerOnly && !controller) continue;
      // A session's own stream goes only to windows showing it; connections without a window see all.
      const shows = ctx.windows.get(connectionId)?.session.identity.sessionId;
      if (about !== undefined && shows !== undefined && shows !== about) continue;
      if (!knownTo(ctx, connectionId)(subject)) continue;
      try {
        let outgoing = frame;
        if (
          notice.kind === "notification" &&
          isRecord(notice.params) &&
          isRecord(notice.params["snapshot"])
        ) {
          const { pendingApproval: held, ...unheld } = notice.params["snapshot"];
          // The prompt's arguments reach only a controlling window, whatever else the snapshot holds.
          const snapshot =
            controller && held !== undefined ? { ...unheld, pendingApproval: held } : unheld;
          const profile = snapshot["profile"];
          const profileId =
            isRecord(profile) && typeof profile["id"] === "string" ? profile["id"] : undefined;
          if (
            profileId !== undefined ||
            whole !== undefined ||
            (held !== undefined && !controller)
          ) {
            const { selectionRevision: _originSelection, ...retained } = snapshot;
            outgoing = encodeRpcNotification(
              notice.method,
              controlValue({
                ...notice.params,
                snapshot: {
                  ...(profileId === undefined ? snapshot : retained),
                  ...(whole === undefined ? {} : { queue: queueFor(whole, connectionId) }),
                  ...(profileId !== undefined &&
                  ctx.profileCatalog.loadProfile(profileId)?.status === "available"
                    ? { selectionRevision: selectionToken(profileId, connectionId) }
                    : {}),
                },
              }) as ControlObject,
            );
          }
        }
        sent = send(outgoing) || sent;
      } catch {
        /* Other recipients still receive the commit. */
      }
    }
    return sent;
  }
  function publishQueue(): void {
    ctx.queueCursor++;
    const snapshot = wholeQueue();
    queueReplay.push({ cursor: ctx.queueCursor.toString(), snapshot });
    if (queueReplay.length > 64) queueReplay.shift();
    for (const id of queueFollowers) {
      try {
        if (ctx.savedNoticeChannels.get(id)?.(queueFrame(snapshot, id))) continue;
      } catch {
        /* A dead client cannot roll back a queue commit. */
      }
      queueFollowers.delete(id);
    }
  }
  function trustedSelection(current: SessionContext, connectionId: string) {
    const admission = admitForSession(ctx.profileCatalog, connectionId, current);
    return {
      identity: current.identity,
      ...(current.state.model === undefined ? {} : { sessionModel: current.state.model }),
      clientId: ctx.clientInstances.get(connectionId) ?? CLIENT_ID,
      profileDraftClientId: connectionId,
      execution: current.selectionExecution,
      selectionRevision: digest(JSON.stringify(admission)),
      selectionReferences: {
        workspace: ctx.workspaceIdentity,
        // A folder with no MCP connections built yet has nothing connected to refer to.
        ...(ctx.selectMcpTools
          ? {}
          : ctx.folderMcp
              .get(ctx.workspaceOf(connectionId).identity)
              ?.references(current.profile.id)),
        skills: String(ctx.skillSettingsGeneration),
        commandApproval: digest(JSON.stringify(ctx.commandApprovalOptionsFor(current.profile.id))),
        // A saved binding whose account was removed must not make the runtime unopenable;
        // admission reports it as unavailable instead of throwing.
        providerBinding: providerBindingIdentity(
          admission.status === "admitted"
            ? providerBindingFor(admission.snapshot.profile, ctx.providers)
            : undefined,
        ),
      },
    };
  }
  /** What a selection is offered against for a profile no session is open in. */
  const unopened = new Map<string, SessionContext>();
  function selectionToken(profileId: string, connectionId: string): string {
    // The asking window's own chat, so its token names the chat it submits in.
    const own = ctx.windows.get(connectionId)?.session;
    let current = own?.profile.id === profileId ? own : ctx.sessionOfProfile(profileId);
    if (!current) {
      const profile = ctx.profileCatalog.loadProfile(profileId);
      if (profile?.status !== "available") throw new Error("selection profile unavailable");
      // Only a stand-in: the profile's own session is read from the journal when a window opens it.
      current =
        unopened.get(profileId) ??
        initialSession(ctx.stateDirectory, profile.definition, ctx.providers.length > 0);
      unopened.set(profileId, current);
    }
    return issueClientSelectionToken(trustedSelection(current, connectionId));
  }
  /** Whether a pause of its session keeps this queued message from starting. */
  function heldByPause(entry: { receipt: JournalQueueReceipt; resumeAfterStop?: boolean }) {
    const pause = ctx.queuePauses.get(pauseKey(entry.receipt.scope.identity));
    return pause !== undefined && !(pause.reason === "stopped" && entry.resumeAfterStop === true);
  }
  /** D16: a person's queue sends nothing while no window shows it; other submitters' goes on. */
  function unwatched(clientId: string): boolean {
    return (
      clientId.startsWith(INTERFACE_CLIENT_PREFIX) &&
      ![...ctx.clientInstances.values()].some((id) => id.startsWith(INTERFACE_CLIENT_PREFIX))
    );
  }
  // Sessions whose finished turn waits for disk space: they hold neither the queue nor capacity.
  const waitingForSpace = new Set<string>();
  let retryPromotion: NodeJS.Timeout | undefined;
  function releaseWhileWaiting(sessionId: string): void {
    if (waitingForSpace.has(sessionId)) return;
    const running = [...ctx.queue.values()].some(
      ({ receipt }) =>
        receipt.state === "running" && receipt.scope.identity.sessionId === sessionId,
    );
    if (!running) return;
    waitingForSpace.add(sessionId);
    ctx.queueBusy = false;
    promoteQueue();
  }
  function promoteQueue(): void {
    let attempted: { readonly receipt: JournalQueueReceipt } | undefined;
    void serializeQueue(async () => {
      const active = [...ctx.activeTurns.values()].filter(
        (turn) => !waitingForSpace.has(turn.identity.sessionId),
      ).length;
      if (ctx.closing || ctx.queueBusy || active >= MAX_ACTIVE_SESSIONS) return;
      const head = [...ctx.queue.values()]
        .filter(
          (entry) =>
            entry.receipt.state === "queued" &&
            !heldByPause(entry) &&
            !waitingForSpace.has(entry.receipt.scope.identity.sessionId) &&
            !leftForGood(ctx, entry.receipt.scope.identity.sessionId) &&
            !unwatched(entry.receipt.scope.clientId),
        )
        .toSorted((a, b) =>
          BigInt(a.receipt.admissionSequence) < BigInt(b.receipt.admissionSequence) ? -1 : 1,
        )[0];
      if (!head?.run) return;
      attempted = head;
      head.receipt = await ctx.journal.transitionQueue({
        scope: head.receipt.scope,
        expectedVersion: head.receipt.version,
        state: "running",
      });
      ctx.indexQueue(head.receipt);
      // A message sent after a stop runs through the hold; with nothing else held the hold is over.
      const key = pauseKey(head.receipt.scope.identity);
      const stillHeld = [...ctx.queue.values()].some(
        (entry) =>
          entry.receipt.state === "queued" &&
          pauseKey(entry.receipt.scope.identity) === key &&
          heldByPause(entry),
      );
      if (!stillHeld) ctx.queuePauses.delete(key);
      ctx.queueBusy = true;
      publishQueue();
      const { sessionId } = head.receipt.scope.identity;
      // The journal is opened after this module is installed.
      onWaitingForSpace(ctx.journal, releaseWhileWaiting);
      let work: Promise<void>;
      work = head
        .run()
        .then(
          () => undefined,
          () => {
            ctx.pauseSession(head.receipt.scope.identity, "blocked");
          },
        )
        .then(async () => {
          // A full disk is waited out between attempts, so other requests to the queue are answered.
          await onceSpaceReturns(ctx.journal, sessionId, () =>
            serializeQueue(async () => {
              const view = ctx.views
                .loadSessionView(head.receipt.scope.identity)
                .find(
                  (candidate) =>
                    candidate.clientId === head.receipt.scope.clientId &&
                    candidate.submissionId === head.receipt.scope.submissionId,
                );
              const state =
                view?.status === "completed"
                  ? "completed"
                  : view?.status === "stopped"
                    ? "cancelled"
                    : "failed";
              if (!view || view.status === "reconciliation-required")
                ctx.pauseSession(head.receipt.scope.identity, "blocked");
              head.receipt = await ctx.journal.transitionQueue({
                scope: head.receipt.scope,
                expectedVersion: head.receipt.version,
                state,
              });
              ctx.indexQueue(head.receipt);
              const stopKey =
                JSON.stringify(head.receipt.scope.identity) + head.receipt.scope.submissionId;
              // A reply that was finished and only waited for an agent ends as completed when stopped.
              if (
                ctx.continueAfterStop.delete(stopKey) &&
                (view?.status === "stopped" || view?.status === "completed") &&
                ctx.controllingUsers.size > 0
              )
                ctx.queuePauses.delete(pauseKey(head.receipt.scope.identity));
              // A turn that waited for space gave the queue away already.
              if (!waitingForSpace.has(sessionId)) ctx.queueBusy = false;
              publishQueue();
            }),
          );
          return undefined;
        })
        .catch((error: unknown) => {
          ctx.reportFailure("a queued turn could not be completed; its session is paused", error);
          ctx.pauseSession(head.receipt.scope.identity, "blocked");
          if (!waitingForSpace.has(sessionId)) ctx.queueBusy = false;
          publishQueue();
        })
        .finally(() => {
          waitingForSpace.delete(sessionId);
          head.lease?.release();
          head.releaseCustomization?.();
          delete head.releaseCustomization;
          delete head.lease;
          ctx.pluginOwners.delete(JSON.stringify(head.receipt.scope));
          ctx.activeDispatches.delete(work);
          ctx.turnDispatches.delete(work);
          promoteQueue();
          ctx.updateIdle();
          // The run's hosts and folder may now be unused.
          void ctx.reconcileSessionHosts();
        });
      ctx.activeDispatches.add(work);
      ctx.turnDispatches.add(work);
    }).catch((error: unknown) => {
      // Nothing started, so nothing is paused: the message stays queued until there is space.
      if (isDiskFull(error)) {
        clearTimeout(retryPromotion);
        retryPromotion = setTimeout(promoteQueue, 1_000).unref();
        return;
      }
      ctx.reportFailure("a queued turn could not be promoted; its session is paused", error);
      if (attempted) ctx.pauseSession(attempted.receipt.scope.identity, "blocked");
      else ctx.pauseAllSessions();
      publishQueue();
    });
  }
  async function commitApproval(
    approvalId: string,
    target: ControlValue,
    decision: JournalApprovalReceipt["decision"],
  ): Promise<JournalApprovalReceipt> {
    const committed = committedApprovals.get(approvalId);
    if (committed) {
      const targetDigest = digest(parseControlFrame(asJsonFrame(target)).logicalIdentity);
      if (committed.targetDigest !== targetDigest || committed.decision !== decision)
        throw new Error("approval decision conflict");
      return committed;
    }
    const entry = approvalRecords.get(approvalId);
    if (!entry || JSON.stringify(entry.target) !== JSON.stringify(target))
      throw new Error("approval target changed or unavailable");
    const receipt = await ctx.journal.resolveApproval({
      scope: entry.scope,
      approvalId,
      target,
      decision,
    });
    if (!entry.receipt) {
      entry.receipt = receipt;
      committedApprovals.set(approvalId, receipt);
      appendEvent(
        entry.session,
        {
          kind: "approval.resolved",
          approvalId,
          submissionId: entry.scope.submissionId,
          clientId: entry.scope.clientId,
          execution: entry.execution,
          decision: receipt.decision,
        },
        fanout,
      );
      const owner = ctx.pluginOwners.get(JSON.stringify(entry.scope));
      if (owner)
        ctx.pluginEvent(
          owner,
          "approval.resolved",
          receipt.decision === "approved" ? "completed" : "cancelled",
          approvalId,
        );
      entry.settle(receipt.decision);
      ctx.managedPlugins?.channels?.approvalSettled(approvalId);
      notify(fanout, "runtime.approval.resolved", receipt);
      publishQueue();
    }
    return receipt;
  }
}

/** The session a `runtime.session.*` notification is about, from its identity, event frame or snapshot. */
function noticeSession(notice: ReturnType<typeof parseRpcEnvelope>): string | undefined {
  if (
    notice.kind !== "notification" ||
    !notice.method.startsWith("runtime.session.") ||
    !isRecord(notice.params)
  )
    return undefined;
  const { identity, frame, snapshot } = notice.params;
  const source =
    typeof frame === "string"
      ? (JSON.parse(frame) as Record<string, unknown>)["identity"]
      : (identity ??
        (isRecord(snapshot) && isRecord(snapshot["projection"])
          ? snapshot["projection"]["identity"]
          : undefined));
  return isRecord(source) && typeof source["sessionId"] === "string"
    ? source["sessionId"]
    : undefined;
}
