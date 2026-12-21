import { resumeFileTurnSessions, type SelectedMcpTool } from "../../../agent/file-turn-core.ts";
import type { EventHistoryIdentity } from "../../../../../protocol/src/event-contract.ts";
import type { JournalScope } from "../../../storage/journal.ts";
import {
  objectParams,
  rpcError,
  response,
  isRecord,
  exactKeys,
  identifier,
  objectParamsWithOptional,
  digest,
  isHistoryIdentity,
} from "../rpc-frames.ts";
import {
  sessionIdentity,
  pauseKey,
  sameHistoryIdentity,
  initialSession,
  appendEvent,
  executionOf,
} from "../session-state.ts";
import { EffectRefusal } from "../../../plugins/effects.ts";
import { queueRow } from "../queue.ts";
import { providerBindingIdentity, providerBindingFor } from "../provider-binding.ts";
import type { RuntimeContext } from "../context.ts";
import { admittedFolder, ownersToResume } from "../folder-owners.ts";
import { sessionFolder } from "../queue-folders.ts";
import { MAX_MESSAGE_BYTES, sessionMailbox } from "../../../addresses/kinds-session.ts";
import { personPoster } from "../../../sessions/child-steer.ts";
import { windowChild } from "../child-scope.ts";
import { type DispatchRequest, type DispatchResult, UNHANDLED } from "./request.ts";

// The same answer as for a run ID the runtime never had, so another window's subagent stays unseen.
const UNKNOWN_CHILD = new EffectRefusal("stale-scope", "that agent is not kept any more");

export async function handleQueueRequest(
  ctx: RuntimeContext,
  rpcRequest: DispatchRequest,
): Promise<DispatchResult> {
  const { call, connectionId } = rpcRequest;
  const {
    queueSnapshot,
    accounts,
    childEntries,
    childWork,
    stateDirectory,
    queueReplay,
    queueEpoch,
    queueFollowers,
    savedNoticeChannels,
    serializeQueue,
    publishQueue,
    activeTurns,
    queuePauses,
    promoteQueue,
    queue,
    sessions,
    profileCatalog,
    providers,
    selectMcpTools,
    commandApprovalOptionsFor,
    rememberSession,
    fanout,
    prepareQueuedPlugins,
    mcpConnections,
    executeQueued,
    pluginOwners,
    indexQueue,
  } = ctx;
  switch (call.method) {
    case "client.queue.snapshot": {
      if (!objectParams(call.params, [])) return rpcError(call, -32602, "invalid parameters");
      return response(call, queueSnapshot(connectionId));
    }
    case "client.subscription.state": {
      if (!objectParams(call.params, [])) return rpcError(call, -32602, "invalid parameters");
      return response(call, { pauses: accounts.pause.pauses() });
    }
    case "client.child.entries": {
      const childRunId = objectParams(call.params, ["childRunId"])?.["childRunId"];
      if (typeof childRunId !== "string") return rpcError(call, -32602, "invalid parameters");
      const entries =
        windowChild(ctx, connectionId, childRunId) === undefined
          ? undefined
          : await childEntries(childRunId);
      return entries === undefined
        ? rpcError(call, -32008, "that subagent is unknown")
        : response(call, { entries });
    }
    case "client.child.stop": {
      const childRunId = objectParams(call.params, ["childRunId"])?.["childRunId"];
      if (typeof childRunId !== "string") return rpcError(call, -32602, "invalid parameters");
      return windowChild(ctx, connectionId, childRunId) !== undefined &&
        childWork.stopChild(childRunId)
        ? response(call, { status: "ok" })
        : rpcError(call, -32008, "that subagent is not running");
    }
    case "client.child.revive": {
      const childRunId = objectParams(call.params, ["childRunId"])?.["childRunId"];
      if (typeof childRunId !== "string") return rpcError(call, -32602, "invalid parameters");
      try {
        if (windowChild(ctx, connectionId, childRunId) === undefined) throw UNKNOWN_CHILD;
        await childWork.reviveByUser(childRunId);
        return response(call, { status: "ok" });
      } catch (error) {
        return rpcError(
          call,
          -32008,
          error instanceof EffectRefusal ? error.message : "that subagent could not be revived",
        );
      }
    }
    case "client.session.steer": {
      const params = objectParams(call.params, ["sessionId", "text"]);
      const sessionId = params?.["sessionId"];
      const text = params?.["text"];
      if (!identifier(sessionId) || typeof text !== "string")
        return rpcError(call, -32602, "invalid parameters");
      if (text.trim() === "") return rpcError(call, -32602, "the message is empty");
      if (Buffer.byteLength(text) > MAX_MESSAGE_BYTES)
        return rpcError(call, -32602, `the message is longer than ${MAX_MESSAGE_BYTES} bytes`);
      if (sessionFolder(ctx, sessionId) !== ctx.workspaceOf(connectionId).identity)
        return rpcError(call, -32008, "that session is unknown");
      if (![...activeTurns.values()].some((active) => active.identity.sessionId === sessionId))
        return rpcError(call, -32006, "no turn is running to steer");
      // The running turn's next model step reads its session mailbox, so this lands between steps.
      const refused = personPoster(ctx.runTools.addresses.inbox)(
        sessionId,
        sessionMailbox(sessionId),
        text,
      );
      return refused === true ? response(call, { status: "ok" }) : rpcError(call, -32008, refused);
    }
    case "client.child.steer": {
      const params = objectParams(call.params, ["childRunId", "text"]);
      const childRunId = params?.["childRunId"];
      const text = params?.["text"];
      if (typeof childRunId !== "string" || typeof text !== "string")
        return rpcError(call, -32602, "invalid parameters");
      if (text.trim() === "") return rpcError(call, -32602, "the message is empty");
      if (Buffer.byteLength(text) > MAX_MESSAGE_BYTES)
        return rpcError(call, -32602, `the message is longer than ${MAX_MESSAGE_BYTES} bytes`);
      if (windowChild(ctx, connectionId, childRunId) === undefined)
        return rpcError(call, -32008, "that subagent is unknown");
      try {
        return response(call, await childWork.steerByUser(childRunId, text));
      } catch (error) {
        return rpcError(
          call,
          -32008,
          error instanceof EffectRefusal ? error.message : "that subagent could not be steered",
        );
      }
    }
    case "client.subscription.resume":
    case "client.subscription.cancel": {
      const params = objectParams(call.params, ["key"]);
      const key = params?.["key"];
      if (typeof key !== "string") return rpcError(call, -32602, "invalid parameters");
      const done =
        call.method === "client.subscription.resume"
          ? accounts.pause.resume(key)
          : accounts.pause.cancel(key);
      return done
        ? response(call, { status: "ok" })
        : rpcError(call, -32008, "that subscription is no longer paused");
    }
    case "client.queue.read": {
      const params = objectParams(call.params, ["scope"]);
      const target = params?.["scope"];
      if (
        !isRecord(target) ||
        !exactKeys(target, ["identity", "clientId", "submissionId"]) ||
        !isRecord(target["identity"]) ||
        !exactKeys(target["identity"], ["runtimeId", "historyId", "sessionId"]) ||
        !Object.values(target["identity"]).every(identifier) ||
        !identifier(target["clientId"]) ||
        !identifier(target["submissionId"])
      )
        return rpcError(call, -32602, "invalid queue target");
      const scope: JournalScope = {
        identity: {
          runtimeId: target["identity"]["runtimeId"] as string,
          historyId: target["identity"]["historyId"] as string,
          sessionId: target["identity"]["sessionId"] as string,
        },
        clientId: target["clientId"],
        submissionId: target["submissionId"],
      };
      const local = sessionIdentity(stateDirectory, scope.identity.sessionId);
      if (
        scope.identity.runtimeId !== local.runtimeId ||
        scope.identity.historyId !== local.historyId
      )
        return rpcError(call, -32001, "queue target unavailable");
      const receipt = await ctx.journal.readQueue(scope);
      return response(call, receipt ? queueRow(receipt) : null);
    }
    case "client.queue.follow": {
      const params = objectParams(call.params, ["epoch", "cursor"]);
      if (
        !params ||
        typeof params["cursor"] !== "string" ||
        !/^(0|[1-9]\d*)$/u.test(params["cursor"])
      )
        return rpcError(call, -32602, "invalid queue cursor");
      const cursor = BigInt(params["cursor"]);
      const oldest = queueReplay[0];
      if (
        params["epoch"] !== queueEpoch ||
        cursor > ctx.queueCursor ||
        (oldest && cursor < BigInt(oldest.cursor) - 1n)
      ) {
        queueFollowers.delete(connectionId);
        return response(call, { status: "resync-required", snapshot: queueSnapshot(connectionId) });
      }
      const channel = savedNoticeChannels.get(connectionId);
      if (!channel) return rpcError(call, -32004, "notice channel unavailable");
      for (const entry of queueReplay) {
        if (BigInt(entry.cursor) > cursor && !channel(ctx.queueFrame(entry.snapshot, connectionId)))
          return rpcError(call, -32004, "notice channel unavailable");
      }
      queueFollowers.add(connectionId);
      return response(call, {
        status: "following",
        epoch: queueEpoch,
        cursor: ctx.queueCursor.toString(),
      });
    }
    case "client.queue.policy.set": {
      const params = objectParams(call.params, ["mode", "controller"]);
      if (
        !params ||
        (params["mode"] !== "fifo" && params["mode"] !== "single-controller") ||
        (params["mode"] === "fifo"
          ? params["controller"] !== null
          : !identifier(params["controller"]))
      )
        return rpcError(call, -32602, "invalid queue policy");
      const mode = params["mode"];
      const controller = params["controller"];
      const folder = ctx.workspaceOf(connectionId).identity;
      return serializeQueue(async () => {
        if (typeof controller === "string") ctx.queuePolicies.set(folder, { mode, controller });
        else ctx.queuePolicies.delete(folder);
        publishQueue();
        return response(call, queueSnapshot(connectionId));
      });
    }
    case "client.queue.continue": {
      const params = objectParamsWithOptional(call.params, [], ["identity"]);
      if (!params) return rpcError(call, -32602, "invalid parameters");
      const target = params["identity"];
      if (target !== undefined && !isHistoryIdentity(target))
        return rpcError(call, -32602, "invalid session identity");
      // A window continues only its own folder's sessions; another folder's reads as unknown.
      const folder = ctx.workspaceOf(connectionId).identity;
      const held = (identity: EventHistoryIdentity) =>
        (target === undefined || pauseKey(identity) === pauseKey(target)) &&
        sessionFolder(ctx, identity.sessionId) === folder;
      return serializeQueue(async () => {
        if (
          [...activeTurns.values()].some(
            (active) => held(active.identity) && active.controller.signal.aborted,
          )
        )
          return rpcError(call, -32006, "stop has not been confirmed");
        for (const [key, pause] of queuePauses) if (held(pause.identity)) queuePauses.delete(key);
        // Resuming is the person's answer to a cut-off turn: the next message may run again.
        resumeFileTurnSessions(ctx.journal, target);
        publishQueue();
        promoteQueue();
        return response(call, queueSnapshot(connectionId));
      });
    }
    case "client.queue.remove":
    case "client.queue.resume": {
      const params = objectParams(call.params, ["scope", "expectedVersion"]);
      const target = params?.["scope"];
      if (
        !params ||
        !isRecord(target) ||
        !exactKeys(target, ["identity", "clientId", "submissionId"]) ||
        !isRecord(target["identity"]) ||
        !exactKeys(target["identity"], ["runtimeId", "historyId", "sessionId"]) ||
        !Object.values(target["identity"]).every(identifier) ||
        !identifier(target["clientId"]) ||
        !identifier(target["submissionId"]) ||
        !identifier(params["expectedVersion"])
      )
        return rpcError(call, -32602, "invalid queue target");
      const scope: JournalScope = {
        identity: {
          runtimeId: target["identity"]["runtimeId"] as string,
          historyId: target["identity"]["historyId"] as string,
          sessionId: target["identity"]["sessionId"] as string,
        },
        clientId: target["clientId"],
        submissionId: target["submissionId"],
      };
      const resume = call.method === "client.queue.resume";
      const folder = ctx.workspaceOf(connectionId).identity;
      return serializeQueue(async () => {
        // Another folder's message reads as one the queue no longer has.
        const entry = [...queue.values()].find(
          ({ receipt }) =>
            sameHistoryIdentity(receipt.scope.identity, scope.identity) &&
            receipt.scope.clientId === scope.clientId &&
            receipt.scope.submissionId === scope.submissionId &&
            admittedFolder(ctx, receipt.enqueue.frozenSelection) === folder,
        );
        if (
          !entry ||
          entry.receipt.version !== params["expectedVersion"] ||
          (resume
            ? entry.receipt.state !== "suspended"
            : entry.receipt.state !== "queued" && entry.receipt.state !== "suspended")
        )
          return rpcError(call, -32007, "queue target changed");
        let current = sessions.get(scope.identity.sessionId);
        if (resume) {
          const available = profileCatalog.loadProfile(entry.receipt.enqueue.profileId);
          const frozenProfile = entry.receipt.enqueue.frozenSelection?.profile.profile;
          if (
            available?.status !== "available" ||
            !frozenProfile ||
            entry.receipt.enqueue.references["providerBinding"] !==
              providerBindingIdentity(providerBindingFor(frozenProfile, providers)) ||
            selectMcpTools ||
            entry.receipt.enqueue.references["commandApproval"] !==
              digest(JSON.stringify(commandApprovalOptionsFor(entry.receipt.enqueue.profileId)))
          )
            return rpcError(call, -32004, "frozen selection bindings unavailable");
          // The run resumes with the owners of the folder it was admitted in.
          const owners = ownersToResume(ctx, entry.receipt.enqueue.frozenSelection);
          if (owners === undefined)
            return rpcError(call, -32004, "frozen workspace is unavailable");
          const admitted = await (await owners).files.rehydrate(scope);
          if (admitted.status !== "admitted")
            return rpcError(call, -32004, "frozen selection could not be revalidated");
          current ??= initialSession(
            stateDirectory,
            available.definition,
            providers.length > 0,
            scope.identity,
          );
          rememberSession(current);
          if (
            !current.projection.submissions.some(
              (submission) =>
                submission.clientId === scope.clientId &&
                submission.submissionId === scope.submissionId,
            )
          ) {
            appendEvent(
              current,
              {
                kind: "submission.accepted",
                clientId: scope.clientId,
                submissionId: scope.submissionId,
                disposition: "queued",
                execution: executionOf(admitted),
              },
              fanout,
            );
            appendEvent(
              current,
              {
                kind: "submission.suspended",
                clientId: scope.clientId,
                submissionId: scope.submissionId,
              },
              fanout,
            );
          }
          const retained = current;
          const approvalSettings = commandApprovalOptionsFor(current.profile.id);
          let preparedPlugins: ReturnType<typeof prepareQueuedPlugins>;
          let restoredMcp: readonly SelectedMcpTool[];
          try {
            restoredMcp = mcpConnections.select(
              admitted.execution,
              entry.receipt.enqueue.references,
            );
            preparedPlugins = prepareQueuedPlugins(admitted, retained);
          } catch {
            admitted.admission.generationLease?.release();
            return rpcError(call, -32004, "frozen contribution bindings are unavailable");
          }
          entry.releaseCustomization = preparedPlugins.release;
          entry.run = () =>
            executeQueued(retained, admitted, connectionId, fanout, approvalSettings, [
              ...restoredMcp,
              ...preparedPlugins.tools,
            ]);
          if (admitted.admission.generationLease) entry.lease = admitted.admission.generationLease;
          if (ctx.pluginLifecycleActive) pluginOwners.set(JSON.stringify(scope), admitted);
        }
        try {
          entry.receipt = await ctx.journal.transitionQueue({
            scope,
            expectedVersion: entry.receipt.version,
            state: resume ? "queued" : "removed",
            ...(resume ? { revalidated: true } : {}),
          });
        } catch (error) {
          if (resume) {
            entry.lease?.release();
            entry.releaseCustomization?.();
            delete entry.releaseCustomization;
            delete entry.lease;
            delete entry.run;
            pluginOwners.delete(JSON.stringify(scope));
          }
          throw error;
        }
        if (!resume) {
          entry.lease?.release();
          entry.releaseCustomization?.();
          delete entry.releaseCustomization;
          delete entry.lease;
          pluginOwners.delete(JSON.stringify(scope));
        }
        indexQueue(entry.receipt);
        if (
          current?.projection.submissions.some(
            (submission) =>
              submission.clientId === scope.clientId &&
              submission.submissionId === scope.submissionId,
          )
        )
          appendEvent(
            current,
            {
              kind: resume ? "submission.resumed" : "submission.removed",
              submissionId: scope.submissionId,
              clientId: scope.clientId,
            },
            fanout,
          );
        publishQueue();
        if (resume) promoteQueue();
        return response(call, entry.receipt);
      });
    }
    default:
      return UNHANDLED;
  }
}
