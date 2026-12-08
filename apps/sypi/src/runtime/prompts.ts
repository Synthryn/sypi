import { randomUUID } from "node:crypto";
import type { PrivateLocalConnection } from "../../../../packages/client/src/local-connection.ts";
import type { RemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import {
  encodeRpcRequest,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import type { ModelRole } from "../../../../packages/protocol/src/model-controls.ts";
import { failure, type ControlResult, type RuntimeControl } from "./control.ts";
import { record } from "./connect-shared.ts";

/** What sending a prompt and running the user's own shell command need from the connection. */
export interface PromptDeps {
  readonly connection: PrivateLocalConnection;
  readonly peer: RemoteProfilePeer;
  /** The profile of the session served now; `undefined` before the first snapshot. */
  readonly profileId: () => string | undefined;
  /** The runtime took a message: its text can be shown before the saved view has it. */
  readonly admitted: (submissionId: string, text: string) => void;
}

/** Sends to whichever session the runtime serves at the moment of the call. */
export function promptControl(deps: PromptDeps): Pick<RuntimeControl, "send" | "shell"> {
  const { connection, peer } = deps;
  /** One submission under a selection token; resolves to the runtime's status word. */
  const submit = async (
    text: string,
    attachments: Parameters<RuntimeControl["send"]>[1],
    images: Parameters<RuntimeControl["send"]>[2],
    selectionRevision: string,
    role: ModelRole | undefined,
  ): Promise<unknown> => {
    const sequenceId = randomUUID();
    const reply = parseRpcEnvelope(
      await connection.sendFrame(
        encodeRpcRequest("client.session.submit", `sypi-${randomUUID()}`, {
          sequenceId,
          payload: {
            text,
            ...(role === undefined ? {} : { role }),
            ...(attachments === undefined || attachments.length === 0
              ? {}
              : { attachments: attachments.map((reference) => ({ ...reference })) }),
            ...(images === undefined || images.length === 0
              ? {}
              : { images: images.map((image) => ({ ...image })) }),
          },
          selectionRevision,
        }),
      ),
    );
    if (reply.kind !== "response") throw new Error("no reply from the runtime");
    if ("error" in reply) throw new Error(reply.error.message);
    const status = record(reply.result)?.["status"];
    if (status === "admitted") deps.admitted(sequenceId, text);
    return status;
  };
  return {
    async send(text, attachments, images, role): Promise<ControlResult> {
      // The peer holds the freshest token: opening the profile draft re-issues it.
      const profileId = deps.profileId();
      const selectionRevision =
        profileId === undefined ? undefined : peer.getSelectionRevision?.(profileId);
      if (profileId === undefined || selectionRevision === undefined) {
        return { ok: false, reason: "no profile with a provider is selected" };
      }
      // Admitted with no model bound, a message would wait in the queue and never run. The session's
      // own model counts: a profile whose default went stale still sends through it.
      if (peer.sessionDestination()?.status === "unavailable") {
        return {
          ok: false,
          reason: "no model is selected for this session; choose one with /model",
        };
      }
      try {
        let status = await submit(text, attachments, images, selectionRevision, role);
        if (status === "conflict") {
          // The runtime's selection moved since the last read (a package was installed or removed, a
          // setting changed elsewhere). Read it again; the same model means the same message may go.
          const destination = JSON.stringify(peer.getNextDestination(profileId) ?? null);
          await peer.loadDraft(profileId);
          const fresh = peer.getSelectionRevision?.(profileId);
          if (
            fresh !== undefined &&
            fresh !== selectionRevision &&
            JSON.stringify(peer.getNextDestination(profileId) ?? null) === destination
          )
            status = await submit(text, attachments, images, fresh, role);
        }
        if (status !== "admitted") {
          return { ok: false, reason: `the runtime did not admit the message (${String(status)})` };
        }
        return { ok: true };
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
  };
}
