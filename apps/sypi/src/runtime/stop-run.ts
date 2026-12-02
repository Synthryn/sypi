import type { RemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";

type Peer = Pick<RemoteProfilePeer, "openWorkspace" | "stopSession">;
type Target =
  Parameters<Peer["stopSession"]> extends [infer I, infer S, infer E]
    ? { readonly identity: I; readonly submissionId: S; readonly execution: E }
    : never;

/**
 * Stops the agent's run: the one the screen shows, else the one the runtime says is live. A looping
 * run moves on while the screen shows an older step, so a refused stop is asked again for the run
 * the runtime names now. Returns false when nothing runs.
 */
export async function stopAgentRun(peer: Peer, shown: Target | undefined): Promise<boolean> {
  const target = shown ?? (await peer.openWorkspace()).activeStop;
  if (target === undefined) return false;
  const stop = (at: Target) => peer.stopSession(at.identity, at.submissionId, at.execution);
  try {
    await stop(target);
  } catch (error) {
    const live = shown === undefined ? undefined : (await peer.openWorkspace()).activeStop;
    if (live === undefined || JSON.stringify(live) === JSON.stringify(target)) throw error;
    await stop(live);
  }
  return true;
}
