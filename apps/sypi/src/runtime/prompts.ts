import { randomUUID } from "node:crypto";
import type { PrivateLocalConnection } from "../../../../packages/client/src/local-connection.ts";
import type { RemoteProfilePeerWithProviderBindings } from "../../../../packages/client/src/remote-profile-peer.ts";
import {
  encodeRpcRequest,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import { promptTooLong } from "../../../../packages/protocol/src/prompt-limit.ts";
import type { ModelRole } from "../../../../packages/protocol/src/model-controls.ts";
import { failure, type ControlResult, type RuntimeControl } from "./control.ts";
import type { ClientStore } from "../state/client-store.ts";
import type { LiveTurn } from "./adapter-live.ts";
import { record } from "./connect-shared.ts";
import { travelling, type Unanswered } from "./unsent.ts";

/** What sending a prompt and running the user's own shell command need from the connection. */
export interface PromptDeps {
  readonly connection: PrivateLocalConnection;
  readonly peer: RemoteProfilePeerWithProviderBindings;
  /** The profile of the session served now; `undefined` before the first snapshot. */
  readonly profileId: () => string | undefined;
  /** The session messages go to: a sent message shows in it before the runtime has answered. */
  readonly sessionId: () => string;
  /** Shows a running turn's text (the adapter's `live`). */
  readonly live: (turn: LiveTurn) => void;
  /** Takes back a message the runtime then did not take. */
  readonly client: Pick<ClientStore, "withdraw">;
  /** Reads the workspace again, so `profileId` and the header show what the runtime serves now. */
  readonly reread: () => Promise<void>;
}

/** A message whose send failed: sent again, it keeps its ID, so the runtime admits it once. */
let unanswered:
  | {
      readonly message: string;
      readonly id: string;
      readonly sessionId: string;
      readonly held: Unanswered | undefined;
    }
  | undefined;

/** Sends to whichever session the runtime serves at the moment of the call. */
export function promptControl(deps: PromptDeps): Pick<RuntimeControl, "send" | "shell"> {
  const { connection, peer } = deps;
  const sending = (submissionId: string, user: string): (() => void) => {
    const sessionId = deps.sessionId();
    deps.live({ sessionId, submissionId, user });
    return () => deps.client.withdraw(sessionId, `user-${submissionId}`);
  };
  /** One submission under a selection token; resolves to the runtime's status word. */
  const submit = async (
    text: string,
    attachments: Parameters<RuntimeControl["send"]>[1],
    images: Parameters<RuntimeControl["send"]>[2],
    selectionRevision: string,
    role: ModelRole | undefined,
    sequenceId: string,
  ): Promise<unknown> => {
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
    return record(reply.result)?.["status"];
  };
  /** Whether the runtime has this message already; one it has must not be sent a second time. */
  const taken = async (submissionId: string): Promise<boolean> => {
    if ((await peer.getAdmissionMetadata?.(submissionId))?.["status"] !== "available") return false;
    unanswered = undefined;
    await deps.reread();
    return true;
  };
  /**
   * On a new connection: a message that went back to the message box when the old one broke, but had
   * arrived, leaves it again. Answers with that message.
   */
  const lookUp = async (sent: NonNullable<typeof unanswered>): Promise<typeof unanswered> => {
    // One that cannot be looked up now is asked for again when it is sent again.
    if (!(await taken(sent.id).catch(() => false))) return undefined;
    sent.held?.arrived(sent.sessionId);
    return sent;
  };
  // Only while it is looked up: the same words sent later are a new message.
  let looking =
    unanswered?.held !== undefined && unanswered.sessionId === deps.sessionId()
      ? lookUp(unanswered).finally(() => (looking = undefined))
      : undefined;
  return {
    async send(text, attachments, images, role): Promise<ControlResult> {
      const message = (): string =>
        JSON.stringify([deps.sessionId(), role, text, attachments, images]);
      if (looking !== undefined) {
        const arrived = await looking;
        // Sent again before the message box was emptied.
        if (arrived?.message === message()) return { ok: true, submissionId: arrived.id };
      }
      const held = travelling();
      const tooLong = promptTooLong(text);
      if (tooLong !== undefined) return { ok: false, reason: tooLong };
      // The peer holds the freshest token: opening the profile draft re-issues it.
      const profileId = deps.profileId();
      const selectionRevision =
        profileId === undefined ? undefined : peer.getSelectionRevision?.(profileId);
      // Which fix a refusal offers: choosing a model when a provider is connected, else signing in.
      const unbound = async (reason: string): Promise<ControlResult> => {
        try {
          return (await peer.listProviderBindings()).length === 0
            ? {
                ok: false,
                reason: "no provider is connected; sign in with /login",
                fix: "provider.login",
              }
            : { ok: false, reason, fix: "model.pick" };
        } catch (error) {
          return failure(error);
        }
      };
      if (profileId === undefined || selectionRevision === undefined) {
        return unbound("no profile with a provider is selected");
      }
      // Admitted with no model bound, a message would wait in the queue and never run. The session's
      // own model counts: a profile whose default went stale still sends through it.
      if (peer.sessionDestination()?.status === "unavailable") {
        return unbound(
          "no model is selected for this session; choose one with /model, or --model for a headless run",
        );
      }
      const prior = unanswered?.message === message() ? unanswered.id : undefined;
      try {
        if (prior !== undefined && (await taken(prior))) return { ok: true, submissionId: prior };
      } catch (error) {
        return failure(error);
      }
      let shown = prior ?? randomUUID();
      held?.goesAs(deps.sessionId(), shown);
      // The bubble paints on the frame of the key press, not after the runtime's round trip; a
      // message the runtime then does not take is withdrawn again.
      let unsend = sending(shown, text);
      try {
        let status = await submit(text, attachments, images, selectionRevision, role, shown);
        // The runtime may still have been taking the first one when it was asked.
        if (status !== "admitted" && prior !== undefined && (await taken(prior)))
          return { ok: true, submissionId: prior };
        if (status === "conflict") {
          // Another window may have deleted this window's profile, which moved it to another one;
          // the deleted profile has no draft left to read again.
          await deps.reread();
          const now = deps.profileId();
          if (now !== undefined && now !== profileId) {
            unsend();
            const label = peer.listProfiles().find((profile) => profile.id === now)?.label ?? now;
            return {
              ok: false,
              reason: `Another SyPi window switched this workspace to ${label}; your message wasn't sent. Use /profile to choose one.`,
            };
          }
          // The runtime's selection moved since the last read (a package was installed or removed, a
          // setting changed elsewhere). Read it again; the same model means the same message may go.
          const destination = JSON.stringify(peer.getNextDestination(profileId) ?? null);
          await peer.loadDraft(profileId);
          const fresh = peer.getSelectionRevision?.(profileId);
          if (
            fresh !== undefined &&
            fresh !== selectionRevision &&
            JSON.stringify(peer.getNextDestination(profileId) ?? null) === destination
          ) {
            // A new submission ID: the bubble moves over to it in the same frame.
            const retry = randomUUID();
            unsend();
            unsend = sending(retry, text);
            shown = retry;
            held?.goesAs(deps.sessionId(), shown);
            status = await submit(text, attachments, images, fresh, role, shown);
          }
        }
        unanswered = undefined;
        if (status !== "admitted") {
          unsend();
          return { ok: false, reason: `the runtime did not admit the message (${String(status)})` };
        }
        return { ok: true, submissionId: shown };
      } catch (error) {
        // The runtime may have taken it before the connection dropped.
        unanswered = { message: message(), id: shown, sessionId: deps.sessionId(), held };
        unsend();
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
        const id = result?.["id"];
        return result?.["status"] === "started" && typeof id === "string"
          ? { ok: true, shellId: id }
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
