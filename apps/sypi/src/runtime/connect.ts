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
import { commandOffered, noOffers, type CommandOffered } from "./approval-patterns.ts";
import type { ClientStore } from "../state/client-store.ts";
import { sessionTitles } from "./session-titles.ts";
import { createRuntimeAdapter, type SystemText } from "./adapter.ts";
import type { RuntimeClientSnapshot } from "../../../../packages/client/src/snapshot.ts";
import type { RuntimeEndpoint } from "./attach.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import { peerLeftovers } from "./leftovers.ts";
import { createSubscriptionSource, loadPauses } from "./subscription.ts";
import { loadJobs } from "./jobs-feed.ts";
import { resetsSource } from "./resets.ts";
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
import { readToolsFirst } from "./tool-reads.ts";
import { createPluginConsent, delegationPackage } from "./plugin-consent.ts";
import { pluginOpenFeed } from "./open-file.ts";
import { routeNotices } from "./notice-routes.ts";
import { wireExtensions } from "./extensions-wire.ts";
import { createSubagentSource } from "./subagents.ts";
import { peerQueue } from "./queue-peer.ts";
import { peerQuit } from "./quit.ts";
import { stopAgentRun } from "./stop-run.ts";
import { childEntries, followQueue } from "./queue-follow.ts";
import { failure, type ContextView, type ControlResult, type RuntimeControl } from "./control.ts";
import { profileRoles, servedStatus } from "./profile-roles.ts";
import { sendPolicy } from "./policy.ts";
import { sideControl } from "./side-control.ts";
import { agentControls } from "./agent-controls.ts";
import { hostToolControl } from "./host-tool-control.ts";
import { contextViewOf, libraryControl } from "./catalog.ts";
import { readbackControls } from "./readbacks.ts";
import { openApprovalDetails } from "./approval-details.ts";
import { createExitPeer } from "../../../../packages/client/src/exit-peer.ts";
import {
  answerApproval,
  describedOnly,
  activeRunTarget,
  commandWaiting,
  type RuntimePolicy,
  type RuntimeSession,
} from "./connect-shared.ts";
import { approvalDescriber } from "./describe-approvals.ts";
export type { RuntimePolicy, RuntimeSession };
/** This window to the runtime, the same across its reconnects: the queue rows it sends carry it. */
const WINDOW_ID = randomUUID();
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
    clientInstanceId: WINDOW_ID,
  });
  try {
    const peer = createRemoteProfilePeer(connection);
    const consent = createPluginConsent({
      connection,
      peer,
      sessionId: () => session.snapshot?.projection.identity.sessionId ?? "",
      changed: () => session.snapshot !== undefined && feed(session.snapshot),
      autoApprove: extensions?.autoApprove,
      delegationPin: delegationPackage(extensions?.checkout?.catalog.packages),
    });
    const titles = sessionTitles(client);
    const adapter = createRuntimeAdapter(client, systemText === undefined ? {} : { systemText });
    let pending: PrivateRuntimeApproval | undefined;
    let pendingCommand: PrivateRuntimeCommandApproval | undefined;
    const approvals = approvalDescriber(() => resync());
    const commandPatternCache = new Map<string, CommandOffered>();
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
        projection: describedOnly(snapshot.projection, details, approvals.asked),
        activity: session.activity,
        approvalDetails: details,
        // The user's own `!` commands wait in a control history, and another session's file approval
        // outside this projection: both are answered here.
        ...consent.elsewhere([
          ...(pendingCommand === undefined || inProjection ? [] : [pendingCommand.approvalId]),
          ...(pending === undefined ? [] : [pending.approvalId]),
        ]),
      });
      titles.follow(snapshot.projection.identity.sessionId);
      // A waiting approval the last read did not describe: read again until one does.
      approvals.see(snapshot.projection.waitingApprovals, (id) => details[id] !== undefined);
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
    const read = async (
      directory?: string,
    ): Promise<[RemoteWorkspaceSnapshot, PrivateRuntimeCommandApproval | undefined]> => {
      const workspaceRead = await peer.openWorkspace(directory);
      const command = await commandWaiting(peer);
      if (command !== undefined && !commandPatternCache.has(command.approvalId)) {
        const target = {
          approvalId: command.approvalId,
          callId: command.callId,
          execution: command.execution,
          binding: command.bindings.decision,
        };
        const offered = await peer
          .getCommandApprovalOffers(target)
          .then(commandOffered, () => noOffers);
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
    const hostTools = hostToolControl(call, request);
    const subscription = createSubscriptionSource(call);
    const leftovers = peerLeftovers(call, request, client);
    const subagents = createSubagentSource(call, childEntries(request));
    const queue = peerQueue(peer, subagents, () => activeTarget(), { clientId: WINDOW_ID });
    // Only the first open names the folder: a resync must not fail because it was since removed.
    const [opened, openCommand] = await read(workspace);
    if (opened.runtime.selectionRevision !== undefined)
      await peer.loadDraft(opened.runtime.profile.id);
    session.setConnection("connected");
    const contextListeners = new Set<() => void>();
    const opens = pluginOpenFeed(() => session.snapshot?.projection.identity.sessionId);
    apply(opened, openCommand);
    void loadPauses(subscription, () => request("client.subscription.state", {}), client);
    void followQueue(request, session.snapshot?.queue, queue);
    void loadJobs(request, client);
    const tools = readToolsFirst(resync, (frames) => session.receiveEventFrames(frames));
    const stopListening = routeNotices(connection, {
      frame: (frame) => tools.frame(frame),
      progress: (params) => tools.after(() => adapter.progress(params)),
      resync: () => void resync(),
      queue: (params) => queue.followNotice(params),
      pauses: (pauses) => subscription.pauses.set(pauses),
      jobs: () => void loadJobs(request, client),
      context: () => contextListeners.forEach((listener) => listener()),
      hostTool: hostTools.receive,
      plugin: (method, params) => opens.receive(method, params),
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
        sessionId: () => session.snapshot?.projection.identity.sessionId ?? "",
        live: (turn) => adapter.live(turn),
        client,
        reread: resync,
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
          if (!(await stopAgentRun(peer, activeTarget())))
            return { ok: false, reason: "nothing is running" };
          return { ok: true };
        } catch (error) {
          return failure(error);
        }
      },
      approve: (approvalId, choice, pattern, review, note) =>
        consent.owns(approvalId)
          ? consent.answer(approvalId, choice)
          : answerApproval(
              { peer, read, resync, exclusive },
              approvalId,
              choice,
              pattern,
              review,
              note,
            ),
      ...agentControls(call, request),
      hostTools: hostTools.control,
      async context(): Promise<ContextView | undefined> {
        const sessionId = session.snapshot?.session.id;
        const state = sessionId === undefined ? null : await peer.getContextState(sessionId);
        return state === null ? undefined : contextViewOf(state);
      },
      library: titles.wrap(libraryControl(peer, switching.resume, () => session.snapshot)),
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
        const sessionId = session.snapshot?.session.id;
        if (sessionId === undefined) return { ok: false, reason: "no session is open" };
        try {
          const staged = await peer.requestCompaction(sessionId, compaction);
          return staged || compaction.cancel === true
            ? { ok: true }
            : { ok: false, reason: "the runtime did not stage the compaction" };
        } catch (error) {
          return failure(error);
        }
      },
      async decideCompaction(choice): Promise<ControlResult> {
        const sessionId = session.snapshot?.session.id;
        try {
          const state = sessionId === undefined ? null : await peer.getContextState(sessionId);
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
      steer: (text) =>
        call("client.session.steer", { sessionId: session.snapshot?.session.id, text }),
      side: sideControl(
        (askId, question, context) => {
          const sessionId = session.snapshot?.session.id;
          return sessionId === undefined
            ? Promise.reject(new Error("no session is open"))
            : peer.askSide(sessionId, askId, question, context);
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
      status: servedStatus(session, opened.runtime.profile.label, workspace),
      control,
      subscription,
      resets: resetsSource(request),
      leftovers,
      subagents,
      queue,
      exit: peerQuit(createExitPeer(connection)),
      memory: plugins?.memory ?? unavailableMemory(),
      ...profilePeers(
        adoptingSelection(exclusiveSelection(peer, exclusive), adopt, client),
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
      setPolicy: (policy) => sendPolicy(request, roles.split(policy)),
      readback: () => exclusive(async () => apply(...(await read()))),
      get sessionId() {
        return session.snapshot?.projection.identity.sessionId;
      },
      async detach(): Promise<ControlResult> {
        try {
          const retired = await createExitPeer(connection).retire();
          if (retired.status === "busy") return { ok: false, reason: retired.reason };
          stopListening();
          approvals.stop();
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
        approvals.stop();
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
