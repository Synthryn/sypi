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
} from "../../../../packages/runtime/src/service/application.ts";
import type { ApprovalDetail } from "../state/entities.ts";
import type { ClientStore } from "../state/client-store.ts";
import { createRuntimeAdapter } from "./adapter.ts";
import type { RuntimeClientSnapshot } from "../../../../packages/client/src/snapshot.ts";
import type { RuntimeEndpoint } from "./attach.ts";
import { parseSubscriptionPauses } from "../../../../packages/protocol/src/subscription-pause.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import { createSubscriptionSource, loadPauses } from "./subscription.ts";
import { portableContributionMode } from "../../../../packages/protocol/src/plugin-contribution-contract.ts";
import { createPluginClient } from "../../../../packages/client/src/plugin-client.ts";
import { openPluginSurface } from "./plugins.ts";
import { unavailableMemory } from "./memory.ts";
import { peerMcp } from "./mcp-peer.ts";
import { peerExtensions, type ExtensionsOptions } from "./extensions-peer.ts";
import { unavailableExtensions } from "./extensions.ts";
import { peerSkills } from "./skill-settings.ts";
import { loadRecordedSession } from "./recorded.ts";
import { peerModels } from "./models-peer.ts";
import { agentsFromQueue, createSubagentSource } from "./subagents.ts";
import { failure, type ContextView, type ControlResult, type RuntimeControl } from "./control.ts";
import { sideControl } from "./side-control.ts";
import { contextViewOf, libraryControl, usageControl } from "./catalog.ts";
import { createExitPeer } from "../../../../packages/client/src/exit-peer.ts";
import {
  answerApproval,
  describeApproval,
  activeRunTarget,
  describeCommandApproval,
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
): Promise<RuntimeSession> {
  const connection = await connectPrivateLocalService({
    socketPath: endpoint.socketPath,
    credentialPath: endpoint.userCredentialPath,
  });
  try {
    const peer = createRemoteProfilePeer(connection);
    const adapter = createRuntimeAdapter(client);
    let resyncing = false;
    let again = false;
    /** The approvals the runtime described at the last read; events only say that one is waiting. */
    let pending: PrivateRuntimeApproval | undefined;
    let pendingCommand: PrivateRuntimeCommandApproval | undefined;
    const asked = new Set<string>();
    const feed = (snapshot: RuntimeClientSnapshot): void => {
      const details: Record<string, ApprovalDetail> = {};
      if (pending !== undefined) details[pending.approvalId] = describeApproval(pending);
      if (pendingCommand !== undefined) {
        details[pendingCommand.approvalId] = describeCommandApproval(pendingCommand);
      }
      const inProjection = snapshot.projection.waitingApprovals.some(
        (waiting) => waiting.approvalId === pendingCommand?.approvalId,
      );
      subagents.agents.set(
        agentsFromQueue(snapshot.queue?.children ?? [], subagents.agents.get(), Date.now()),
      );
      adapter.ingest({
        ...snapshot,
        activity: session.activity,
        approvalDetails: details,
        // The user's own `!` commands wait in a control history, outside the projection.
        waitingElsewhere:
          pendingCommand === undefined || inProjection ? [] : [pendingCommand.approvalId],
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
    const apply = (
      opened: RemoteWorkspaceSnapshot,
      command?: PrivateRuntimeCommandApproval,
    ): void => {
      pending = opened.pendingApproval;
      pendingCommand = command;
      session.replaceSnapshot(opened.snapshotFrame, opened.runtime);
    };
    /** The workspace plus the command approval waiting, if any (a failed second read means none). */
    const read = async (): Promise<
      [RemoteWorkspaceSnapshot, PrivateRuntimeCommandApproval | undefined]
    > => {
      const workspaceRead = await peer.openWorkspace();
      const command = await peer.getCommandState().then(
        (state) => state.pendingApproval,
        () => undefined,
      );
      return [workspaceRead, command];
    };
    const resync = async (): Promise<void> => {
      if (resyncing) {
        again = true;
        return;
      }
      resyncing = true;
      try {
        apply(...(await read()));
      } catch {
        // The next frame or terminal notice asks again; a dead socket is reported by its close.
      } finally {
        resyncing = false;
        if (again) {
          again = false;
          void resync();
        }
      }
    };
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
    const subagents = createSubagentSource(call);

    const [opened, openCommand] = await read();
    if (opened.runtime.selectionRevision !== undefined) {
      await peer.loadDraft(opened.runtime.profile.id);
    }
    session.setConnection("connected");
    const contextListeners = new Set<() => void>();
    apply(opened, openCommand);
    void loadPauses(subscription, () => request("client.subscription.state", {}));

    const stopListening = connection.onFrame((frame) => {
      const envelope = parseRpcEnvelope(frame);
      if (envelope.kind !== "notification") return;
      const params = record(envelope.params);
      if (envelope.method === "runtime.session.event" && typeof params?.["frame"] === "string") {
        session.receiveEventFrames([new TextEncoder().encode(params["frame"])]);
      } else if (
        envelope.method === "runtime.session.terminal" ||
        envelope.method === "runtime.shell.updated" ||
        envelope.method === "runtime.command.approval.pending" ||
        envelope.method === "runtime.command.approval.resolved"
      ) {
        // Tool results and user shell output arrive with the readback, not the event stream.
        void resync();
      } else if (envelope.method === "runtime.subscription.pause") {
        const pauses = parseSubscriptionPauses(params?.["pauses"]);
        if (pauses !== undefined) subscription.pauses.set(pauses);
      } else if (envelope.method.startsWith("runtime.context.")) {
        for (const listener of contextListeners) listener();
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

    const control: RuntimeControl = {
      async send(text, attachments): Promise<ControlResult> {
        // The peer holds the freshest token: opening the profile draft re-issues it.
        const profileId = session.snapshot?.profile.id;
        const selectionRevision =
          profileId === undefined ? undefined : peer.getSelectionRevision?.(profileId);
        if (selectionRevision === undefined) {
          return { ok: false, reason: "no profile with a provider is selected" };
        }
        try {
          const reply = parseRpcEnvelope(
            await connection.sendFrame(
              encodeRpcRequest("client.session.submit", `sypi-${randomUUID()}`, {
                sequenceId: randomUUID(),
                payload: {
                  text,
                  ...(attachments === undefined || attachments.length === 0
                    ? {}
                    : { attachments: attachments.map((reference) => ({ ...reference })) }),
                },
                selectionRevision,
              }),
            ),
          );
          if (reply.kind !== "response") return { ok: false, reason: "no reply from the runtime" };
          if ("error" in reply) return { ok: false, reason: reply.error.message };
          const status = record(reply.result)?.["status"];
          return status === "admitted"
            ? { ok: true }
            : { ok: false, reason: `the runtime did not admit the message (${String(status)})` };
        } catch (error) {
          return failure(error);
        }
      },
      async shell(command, addToContext): Promise<ControlResult> {
        try {
          const reply = parseRpcEnvelope(
            await connection.sendFrame(
              encodeRpcRequest("client.session.shell", `sypi-${randomUUID()}`, {
                command,
                addToContext,
              }),
            ),
          );
          if (reply.kind !== "response") return { ok: false, reason: "no reply from the runtime" };
          if ("error" in reply) return { ok: false, reason: reply.error.message };
          const result = record(reply.result);
          const reason = result?.["reason"];
          return result?.["status"] === "started"
            ? { ok: true }
            : {
                ok: false,
                reason: typeof reason === "string" ? reason : "the runtime refused the command",
              };
        } catch (error) {
          return failure(error);
        }
      },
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
      approve: (approvalId, choice) => answerApproval({ peer, read, resync }, approvalId, choice),
      async context(): Promise<ContextView | undefined> {
        const profileId = session.snapshot?.profile.id;
        const state = profileId === undefined ? null : await peer.getContextState(profileId);
        return state === null ? undefined : contextViewOf(state);
      },
      library: libraryControl(peer, (stored) => {
        const identity = session.snapshot?.projection.identity;
        return identity === undefined
          ? Promise.resolve<ControlResult>({ ok: false, reason: "no session is open" })
          : loadRecordedSession(peer, client, identity, stored);
      }),
      ...(plugins?.goal === undefined ? {} : { goal: plugins.goal }),
      usage: usageControl(peer, () => session.snapshot?.profile.id),
      onContextChanged(listener) {
        contextListeners.add(listener);
        return () => void contextListeners.delete(listener);
      },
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

    return {
      status: { profile: opened.runtime.profile.label, workspace },
      control,
      subscription,
      subagents,
      memory: plugins?.memory ?? unavailableMemory(),
      mcp: peerMcp(peer, () => session.snapshot?.profile.id),
      extensions:
        plugins === undefined || extensions === undefined
          ? unavailableExtensions()
          : peerExtensions({
              plugins: pluginClient,
              contributions: plugins.contributions,
              ...extensions,
            }),
      skills: (files) =>
        peerSkills(
          peer,
          { profile: () => session.snapshot?.profile.id, workspace: () => workspace },
          files,
        ),
      models: peerModels(peer, () => session.snapshot?.profile.id),
      setPolicy: (policy) => call("client.runtime.policy.set", policy as unknown as ControlObject),
      sessionId: session.snapshot?.projection.identity.sessionId,
      async detach(): Promise<ControlResult> {
        try {
          const retired = await createExitPeer(connection).retire();
          if (retired.status === "busy") return { ok: false, reason: retired.reason };
          stopListening();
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
