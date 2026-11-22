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
import type { PrivateRuntimeApproval } from "../../../../packages/runtime/src/service/application.ts";
import type { ApprovalDetail } from "../state/entities.ts";
import type { RuntimeStatus } from "../state/app-state.ts";
import type { ClientStore } from "../state/client-store.ts";
import { createRuntimeAdapter, isPromptSlot } from "./adapter.ts";
import type { RuntimeClientSnapshot } from "../../../../packages/client/src/snapshot.ts";
import type { RuntimeEndpoint } from "./attach.ts";
import { failure, type ControlResult, type RuntimeControl } from "./control.ts";

/** What a file approval asks for, in the words the approval dock shows. */
function describeApproval(approval: PrivateRuntimeApproval): ApprovalDetail {
  const model = approval.principal === undefined ? "" : approval.principal.model;
  return {
    tool: approval.operation ?? "file",
    arguments: [
      `path: ${approval.path}`,
      ...(approval.operation === undefined ? [] : [`operation: ${approval.operation}`]),
      ...(model === "" ? [] : [`requested by: ${model}`]),
      `replacement: ${approval.replacement.length} characters`,
    ].join("\n"),
    scope: approval.resourcePath,
  };
}

export interface RuntimeSession {
  readonly status: RuntimeStatus;
  readonly control: RuntimeControl;
  close(): Promise<void>;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/**
 * Authenticate to the runtime, open the workspace and keep `client` current: the opening snapshot
 * and every later event frame go through the client projection into the one `UiEvent` adapter. A
 * frame the projection cannot apply, or a finished run, re-reads the workspace.
 */
export async function connectRuntime(
  endpoint: RuntimeEndpoint,
  workspace: string,
  client: ClientStore,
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
    /** The approval the runtime described at the last read; events only say that one is waiting. */
    let pending: PrivateRuntimeApproval | undefined;
    const asked = new Set<string>();
    const feed = (snapshot: RuntimeClientSnapshot): void => {
      adapter.ingest({
        ...snapshot,
        activity: session.activity,
        approvalDetails:
          pending === undefined ? {} : { [pending.approvalId]: describeApproval(pending) },
      });
      // A waiting approval the last read did not describe: read once more to learn what it asks.
      for (const waiting of snapshot.projection.waitingApprovals) {
        if (pending?.approvalId === waiting.approvalId || asked.has(waiting.approvalId)) continue;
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
    const apply = (opened: RemoteWorkspaceSnapshot): void => {
      pending = opened.pendingApproval;
      session.replaceSnapshot(opened.snapshotFrame, opened.runtime);
    };
    const resync = async (): Promise<void> => {
      if (resyncing) {
        again = true;
        return;
      }
      resyncing = true;
      try {
        apply(await peer.openWorkspace());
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

    const opened = await peer.openWorkspace();
    if (opened.runtime.selectionRevision !== undefined) {
      await peer.loadDraft(opened.runtime.profile.id);
    }
    session.setConnection("connected");
    apply(opened);

    const stopListening = connection.onFrame((frame) => {
      const envelope = parseRpcEnvelope(frame);
      if (envelope.kind !== "notification") return;
      const params = record(envelope.params);
      if (envelope.method === "runtime.session.event" && typeof params?.["frame"] === "string") {
        session.receiveEventFrames([new TextEncoder().encode(params["frame"])]);
      } else if (envelope.method === "runtime.session.terminal") {
        // Tool results arrive with the journal readback, not the event stream.
        void resync();
      }
    });
    const stopOnDisconnect = connection.onDisconnect?.(() => session.setConnection("disconnected"));

    /** The run to stop: the one the projection reports as started and not yet terminal. */
    const activeTarget = () => {
      const projection = session.snapshot?.projection;
      const submission = projection?.submissions.find(
        (item) =>
          item.disposition === "started" &&
          item.terminal === null &&
          item.execution !== null &&
          !isPromptSlot(item.submissionId),
      );
      const execution = submission?.execution;
      return projection === undefined || submission === undefined || !execution
        ? undefined
        : {
            identity: projection.identity,
            submissionId: submission.submissionId,
            execution,
          };
    };

    const control: RuntimeControl = {
      async send(text): Promise<ControlResult> {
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
                payload: { text },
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
      async stop(): Promise<ControlResult> {
        try {
          const target = activeTarget() ?? (await peer.openWorkspace()).activeStop;
          if (target === undefined) return { ok: false, reason: "nothing is running" };
          await peer.stopSession(target.identity, target.submissionId, target.execution);
          return { ok: true };
        } catch (error) {
          return failure(error);
        }
      },
      async approve(approvalId, choice): Promise<ControlResult> {
        try {
          // Always against a fresh read: only the approval that is pending right now can be answered.
          const target = (await peer.openWorkspace()).pendingApproval;
          if (target?.approvalId !== approvalId) {
            return { ok: false, reason: "that approval is no longer pending" };
          }
          if (choice !== "always") {
            await peer.decideApproval(target, choice === "once" ? "allow-once" : "deny");
          } else {
            const displayed = await peer.getApprovalOffers(target);
            const offer = displayed.offers.find((item) => item.scope.kind === "workspace");
            if (displayed.persistentUnavailableReason !== null) {
              return { ok: false, reason: displayed.persistentUnavailableReason };
            }
            if (offer === undefined || offer.highRisk) {
              return {
                ok: false,
                reason: "a lasting grant for this needs confirming in the full client",
              };
            }
            await peer.decideApproval(target, "always-workspace", {
              displayed,
              offerId: offer.id,
              highRiskConfirmed: false,
            });
          }
          void resync();
          return { ok: true };
        } catch (error) {
          return failure(error);
        }
      },
    };

    return {
      status: { profile: opened.runtime.profile.label, workspace },
      control,
      close: () => {
        stopListening();
        stopOnDisconnect?.();
        return connection.close();
      },
    };
  } catch (error) {
    await connection.close();
    throw error;
  }
}
