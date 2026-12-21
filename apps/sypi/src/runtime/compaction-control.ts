import type { createRemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import { failure, type ControlResult, type RuntimeControl } from "./control.ts";

/** Stage or decide a compaction of the open session; a failed call is a result, never a throw. */
export function compactionControl(
  peer: ReturnType<typeof createRemoteProfilePeer>,
  sessionId: () => string | undefined,
): Pick<RuntimeControl, "compact" | "decideCompaction"> {
  return {
    async compact(compaction): Promise<ControlResult> {
      const id = sessionId();
      if (id === undefined) return { ok: false, reason: "no session is open" };
      try {
        const staged = await peer.requestCompaction(id, compaction);
        return staged || compaction.cancel === true
          ? { ok: true }
          : { ok: false, reason: "the runtime did not stage the compaction" };
      } catch (error) {
        return failure(error);
      }
    },
    async decideCompaction(choice): Promise<ControlResult> {
      const id = sessionId();
      try {
        const state = id === undefined ? null : await peer.getContextState(id);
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
  };
}
