import { randomUUID } from "node:crypto";
import { connectPrivateLocalService } from "../../../../packages/client/src/local-connection.ts";
import {
  createRemoteProfilePeer,
  type RemoteWorkspaceSnapshot,
} from "../../../../packages/client/src/remote-profile-peer.ts";
import { createClientSession } from "../../../../packages/client/src/session.ts";
import {
  encodeRpcRequest,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import type {
  PrivateRuntimeApproval,
  PrivateRuntimeCommandApproval,
} from "../../../../packages/runtime/src/service/application/types.ts";
import type { ApprovalPattern } from "../state/entities.ts";
import { commandPatterns } from "./approval-patterns.ts";
import type { ClientStore } from "../state/client-store.ts";
import { createRuntimeAdapter, type SystemText } from "./adapter.ts";
import type { RuntimeClientSnapshot } from "../../../../packages/client/src/snapshot.ts";
import type { RuntimeEndpoint } from "./attach.ts";
import { parseSubscriptionPauses } from "../../../../packages/protocol/src/subscription-pause.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import { peerLeftovers } from "./leftovers.ts";
import { createSubscriptionSource, loadPauses } from "./subscription.ts";
import { portableContributionMode } from "../../../../packages/protocol/src/plugin-contribution-contract.ts";
import { createPluginClient } from "../../../../packages/client/src/plugin-client.ts";
import { openPluginSurface, outcomeControls } from "./plugins.ts";
import { unavailableMemory } from "./memory.ts";
import { profilePeers } from "./session-peers.ts";
import type { ExtensionsOptions } from "./extensions-peer.ts";
import { peerSkills } from "./skill-settings.ts";
import {
  activeSessionOf,
  adoptingSelection,
  exclusiveSelection,
  sessionSwitching,
} from "./session-switch.ts";
import { promptControl } from "./prompts.ts";
import { createResync } from "./resync.ts";
import { createPluginConsent } from "./plugin-consent.ts";
import { pluginOpenFeed } from "./open-file.ts";
import { wireExtensions } from "./extensions-wire.ts";
import { createSubagentSource } from "./subagents.ts";
import { peerQueue } from "./queue-peer.ts";
import { peerQuit } from "./quit.ts";
import { childEntries, followQueue } from "./queue-follow.ts";
import { failure, type ContextView, type ControlResult, type RuntimeControl } from "./control.ts";
import { profileRoles } from "./profile-roles.ts";
import { sideControl } from "./side-control.ts";
import { agentControls } from "./agent-controls.ts";
import { contextViewOf, libraryControl } from "./catalog.ts";
import { readbackControls } from "./readbacks.ts";
import { createExitPeer } from "../../../../packages/client/src/exit-peer.ts";
import {
  answerApproval,
  openApprovalDetails,
  activeRunTarget,
  commandWaiting,
  record,
  type RuntimePolicy,
  type RuntimeSession,
} from "./connect-shared.ts";
export type { RuntimePolicy, RuntimeSession };

/**
 * Authenticate to the runtime, open the workspace and keep `client` current: the opening snapshot
 * and every later event frame go through the client projection into the one `UiEvent` adapter. A
 * frame the projection cannot apply, or a finished run, re-reads the workspace.
 */
export async function connectRuntime(
  endpoint: RuntimeEndpoint,
  workspace: string,
  client: ClientStore,
  extensions?: ExtensionsOptions,
  systemText?: SystemText,
): Promise<RuntimeSession> {
  const connection = await connectPrivateLocalService({
    socketPath: endpoint.socketPath,
    credentialPath: endpoint.userCredentialPath,
  });
  try {
    const peer = createRemoteProfilePeer(connection);
    const consent = createPluginConsent({
      connection,
      peer,
      sessionId: () => session.snapshot?.projection.identity.sessionId ?? "",
      changed: () => session.snapshot !== undefined && feed(session.snapshot),
    });
    const adapter = createRuntimeAdapter(client, systemText === undefined ? {} : { systemText });
    /** The approvals the runtime described at the last read; events only say that one is waiting. */
    let pending: PrivateRuntimeApproval | undefined;
    let pendingCommand: PrivateRuntimeCommandApproval | undefined;
    const asked = new Set<string>();
    const commandPatternCache = new Map<string, readonly ApprovalPattern[]>();
    let followedQueue: RuntimeClientSnapshot["queue"];
    const feed = (snapshot: RuntimeClientSnapshot): void => {
      const details = {
        ...openApprovalDetails(pending, pendingCommand, commandPatternCache),
        ...consent.waiting(),
      };
      const inProjection = snapshot.projection.waitingApprovals.some(
        (w) => w.approvalId === pendingCommand?.approvalId,
      );
      if (snapshot.queue !== followedQueue) queue.follow((followedQueue = snapshot.queue));
      adapter.ingest({
        ...snapshot,
        activity: session.activity,
        approvalDetails: details,
        // The user's own `!` commands wait in a control history, outside the projection.
        ...consent.elsewhere(
          pendingCommand === undefined || inProjection ? undefined : pendingCommand.approvalId,
        ),
      });
      // A waiting approval the last read did not describe: read once more to learn what it asks.
      for (const waiting of snapshot.projection.waitingApprovals) {
        if (details[waiting.approvalId] !== undefined || asked.has(waiting.approvalId)) continue;
        asked.add(waiting.approvalId);
        void resync();
      }
    };
    const session = createClientSession(
      feed,
      () => void resync(),
      () => {
        if (session.snapshot !== undefined) feed(session.snapshot);
      },
    );
    const roles = profileRoles(peer, () => session.snapshot?.profile.id);
    const apply = (opened: RemoteWorkspaceSnapshot, command?: PrivateRuntimeCommandApproval) => {
      pending = opened.pendingApproval;
      pendingCommand = command;
      session.replaceSnapshot(opened.snapshotFrame, opened.runtime);
      void roles.sync(); // the profile now served holds the roles the settings bind
    };
    /** The workspace plus the command approval waiting, if any (a failed second read means none). */
    const read = async (): Promise<
      [RemoteWorkspaceSnapshot, PrivateRuntimeCommandApproval | undefined]
    > => {
      const workspaceRead = await peer.openWorkspace();
      const command = await commandWaiting(peer);
      if (command !== undefined && !commandPatternCache.has(command.approvalId)) {
        const target = {
          approvalId: command.approvalId,
          callId: command.callId,
          execution: command.execution,
          binding: command.bindings.decision,
        };
        const offered = await peer.getCommandApprovalOffers(target).then(
          (displayed) => commandPatterns(displayed).map((item) => item.pattern),
          () => [],
        );
        commandPatternCache.set(command.approvalId, offered);
      }
      return [workspaceRead, command];
    };
    const { resync, exclusive } = createResync(async () => {
      try {
        apply(...(await read()));
      } catch {
        // The next frame or terminal notice asks again; a dead socket is reported by its close.
      }
    });
    const request = async (method: string, params: ControlObject): Promise<unknown> => {
      const reply = parseRpcEnvelope(
        await connection.sendFrame(encodeRpcRequest(method, `sypi-${randomUUID()}`, params)),
      );
      if (reply.kind !== "response") throw new Error("no reply from the runtime");
      if ("error" in reply) throw new Error(reply.error.message);
      return reply.result;
    };
    const call = async (method: string, params: ControlObject): Promise<ControlResult> => {
      try {
        await request(method, params);
        return { ok: true };
      } catch (error) {
        return failure(error);
      }
    };
    const subscription = createSubscriptionSource(call);
    const leftovers = peerLeftovers(call, request, client);
    const subagents = createSubagentSource(call, childEntries(request));
    const queue = peerQueue(peer, subagents, () => activeTarget());
    const [opened, openCommand] = await read();
    if (opened.runtime.selectionRevision !== undefined)
      await peer.loadDraft(opened.runtime.profile.id);
    session.setConnection("connected");
    const contextListeners = new Set<() => void>();
    const opens = pluginOpenFeed(() => session.snapshot?.projection.identity.sessionId);
    apply(opened, openCommand);
    void loadPauses(subscription, () => request("client.subscription.state", {}), client);
    void followQueue(request, session.snapshot?.queue, queue);
    const stopListening = connection.onFrame((frame) => {
      const envelope = parseRpcEnvelope(frame);
      if (envelope.kind !== "notification") return;
      const params = record(envelope.params);
      if (envelope.method === "runtime.session.event" && typeof params?.["frame"] === "string") {
        session.receiveEventFrames([new TextEncoder().encode(params["frame"])]);
      } else if (envelope.method === "runtime.session.progress") {
        adapter.progress(params);
      } else if (
        envelope.method === "runtime.session.terminal" ||
        envelope.method === "runtime.shell.updated" ||
        envelope.method === "runtime.command.approval.pending" ||
        envelope.method === "runtime.command.approval.resolved"
      ) {
        // Tool results and user shell output arrive with the readback, not the event stream.
        void resync();
      } else if (envelope.method === "runtime.queue.changed") {
        queue.followNotice(params);
      } else if (envelope.method === "runtime.subscription.pause") {
        const pauses = parseSubscriptionPauses(params?.["pauses"]);
        if (pauses !== undefined) subscription.pauses.set(pauses);
      } else if (envelope.method.startsWith("runtime.context.")) {
        for (const listener of contextListeners) listener();
      } else if (envelope.method.startsWith("runtime.plugin.")) {
        opens.receive(envelope.method, params);
      }
    });
    const stopOnDisconnect = connection.onDisconnect?.(() => session.setConnection("disconnected"));
    const snapshot = session.snapshot;
    const pluginClient = createPluginClient(connection, portableContributionMode);
    const plugins =
      snapshot === undefined
        ? undefined
        : await openPluginSurface(
            pluginClient,
            snapshot.projection.identity,
            () => session.snapshot?.profile.id,
          );
    const activeTarget = () => activeRunTarget(session.snapshot?.projection);
    const activeSessionId = () => session.snapshot?.projection.identity.sessionId ?? "";
    const adopt = async (arrival: RemoteWorkspaceSnapshot): Promise<void> => {
      apply(arrival, await commandWaiting(peer));
      await plugins?.follow(
        session.snapshot?.projection.identity ?? arrival.runtime.projection.identity,
      );
    };
    const switching = sessionSwitching({
      peer: exclusiveSelection(peer, exclusive),
      client,
      active: () => activeSessionOf(session.snapshot, activeTarget() !== undefined),
      adopt,
    });
    const control: RuntimeControl = {
      ...promptControl({
        connection,
        peer,
        profileId: () => session.snapshot?.profile.id,
        admitted: (submissionId, text) =>
          adapter.live({ sessionId: activeSessionId(), submissionId, user: text }),
      }),
      async stop(): Promise<ControlResult> {
        try {
          // Escape cancels the user's own shell command first; the agent's run is the next target.
          const shellRunning = session.snapshot?.transcript.some(
            (entry) => entry.tool === "shell" && entry.status === "running",
          );
          if (shellRunning === true) {
            await connection.sendFrame(
              encodeRpcRequest("client.session.shell.stop", `sypi-${randomUUID()}`, {}),
            );
            return { ok: true };
          }
          const target = activeTarget() ?? (await peer.openWorkspace()).activeStop;
          if (target === undefined) return { ok: false, reason: "nothing is running" };
          await peer.stopSession(target.identity, target.submissionId, target.execution);
          return { ok: true };
        } catch (error) {
          return failure(error);
        }
      },
      approve: (approvalId, choice, pattern, review) =>
        consent.owns(approvalId)
          ? consent.answer(approvalId, choice)
          : answerApproval({ peer, read, resync }, approvalId, choice, pattern, review),
      ...agentControls(call, request),
      async context(): Promise<ContextView | undefined> {
        const profileId = session.snapshot?.profile.id;
        const state = profileId === undefined ? null : await peer.getContextState(profileId);
        return state === null ? undefined : contextViewOf(state);
      },
      library: libraryControl(peer, switching.resume, () => session.snapshot?.projection.identity),
      newSession: switching.newSession,
      fork: switching.fork,
      handoff: switching.handoff,
      ...(plugins === undefined ? {} : outcomeControls(plugins)),
      ...(plugins?.goal === undefined ? {} : { goal: plugins.goal }),
      ...readbackControls(peer, () => session.snapshot),
      onContextChanged(listener) {
        contextListeners.add(listener);
        return () => void contextListeners.delete(listener);
      },
      ...opens.control,
      async compact(compaction): Promise<ControlResult> {
        const profileId = session.snapshot?.profile.id;
        if (profileId === undefined) return { ok: false, reason: "no profile is open" };
        try {
          const staged = await peer.requestCompaction(profileId, compaction);
          return staged || compaction.cancel === true
            ? { ok: true }
            : { ok: false, reason: "the runtime did not stage the compaction" };
        } catch (error) {
          return failure(error);
        }
      },
      async decideCompaction(choice): Promise<ControlResult> {
        const profileId = session.snapshot?.profile.id;
        try {
          const state = profileId === undefined ? null : await peer.getContextState(profileId);
          if (state === null || state.offer === null || state.state !== "awaiting-consent") {
            return { ok: false, reason: "the runtime is not waiting for a compaction decision" };
          }
          await peer.decideContextConsent(
            {
              planId: state.offer.plan.id,
              profileId: state.profileId,
              runId: state.runId,
              requestId: state.requestId,
            },
            choice,
          );
          return { ok: true };
        } catch (error) {
          return failure(error);
        }
      },
      side: sideControl(
        (askId, question) => {
          const profileId = session.snapshot?.profile.id;
          return profileId === undefined
            ? Promise.reject(new Error("no profile is open"))
            : peer.askSide(profileId, askId, question);
        },
        (askId) => peer.cancelSide(askId),
      ),
    };

    const wired = wireExtensions({
      plugins,
      client: pluginClient,
      options: extensions,
      profileId: () => session.snapshot?.profile.id,
      peer,
      request,
    });
    return {
      status: { profile: opened.runtime.profile.label, workspace },
      control,
      subscription,
      leftovers,
      subagents,
      queue,
      exit: peerQuit(createExitPeer(connection)),
      memory: plugins?.memory ?? unavailableMemory(),
      ...profilePeers(
        adoptingSelection(exclusiveSelection(peer, exclusive), adopt),
        () => session.snapshot?.profile.id,
        plugins?.views,
      ),
      ...wired,
      skills: (files) =>
        peerSkills(
          peer,
          { profile: () => session.snapshot?.profile.id, workspace: () => workspace },
          files,
        ),
      setPolicy: (policy) => call("client.runtime.policy.set", roles.split(policy)),
      readback: () => exclusive(async () => apply(...(await read()))),
      get sessionId() {
        return session.snapshot?.projection.identity.sessionId;
      },
      async detach(): Promise<ControlResult> {
        try {
          const retired = await createExitPeer(connection).retire();
          if (retired.status === "busy") return { ok: false, reason: retired.reason };
          stopListening();
          consent.dispose();
          await plugins?.close();
          stopOnDisconnect?.();
          await connection.close();
          return { ok: true };
        } catch (error) {
          return failure(error);
        }
      },
      close: () => {
        stopListening();
        consent.dispose();
        void plugins?.close();
        stopOnDisconnect?.();
        return connection.close();
      },
    };
  } catch (error) {
    await connection.close();
    throw error;
  }
}
