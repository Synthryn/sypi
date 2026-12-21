import type { ClientState } from "../../state/client-store.ts";

/** Id prefix of the marker a committed compaction leaves in the transcript. */
const MARKER = "compaction-";

/**
 * How many messages stand above the newest compaction marker: what that compaction replaced in
 * the model's context, so the transcript can fold them. 0 when the session has no marker.
 */
export function foldedBefore(state: ClientState, ids: readonly string[]): number {
  const at = ids.findLastIndex(
    (id) => id.startsWith(MARKER) && state.entities.messages[id]?.role === "system",
  );
  return Math.max(0, at);
}
