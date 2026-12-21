import type { RemoteProfilePeerWithProviderBindings } from "../../../../packages/client/src/remote-profile-peer.ts";
import type { RuntimeClientSnapshot } from "../../../../packages/client/src/snapshot.ts";
import { instructionPreviewControl } from "./instructions.ts";
import { toolPreviewControl } from "./tools.ts";
import { originalsControl } from "./originals.ts";
import { savedRequestsControl } from "./saved-requests.ts";
import { contextControls, usageControl } from "./catalog.ts";
import { peerModels } from "./models-peer.ts";
import { statsSource } from "./stats-source.ts";
import { historyControl } from "./history.ts";
import type { RuntimeControl } from "./control.ts";
import { workspaceDirectories } from "./directories-control.ts";

/** The profile-bound readbacks of a runtime: older history pages, usage, saved requests, original outputs, instruction preview, and the workspace's added directories. */
export function readbackControls(
  peer: RemoteProfilePeerWithProviderBindings,
  snapshot: () => RuntimeClientSnapshot | undefined,
): Pick<
  RuntimeControl,
  | "history"
  | "usage"
  | "savedRequests"
  | "stats"
  | "originals"
  | "instructionPreview"
  | "toolPreview"
  | "directories"
  | "clearContext"
  | "contextBlocks"
  | "pruneContext"
> {
  return {
    ...contextControls(peer, () => snapshot()?.session.id),
    directories: workspaceDirectories(peer),
    history: historyControl(peer, snapshot),
    usage: usageControl(peer, () => snapshot()?.projection.identity.sessionId),
    savedRequests: savedRequestsControl(peer, () => {
      const current = snapshot();
      return current === undefined
        ? undefined
        : { profileId: current.profile.id, identity: current.projection.identity };
    }),
    stats: statsSource(
      peer,
      () => {
        const current = snapshot();
        return current === undefined
          ? undefined
          : {
              id: current.profile.id,
              identity: current.projection.identity,
              sequence: "0",
            };
      },
      () => peerModels(peer, () => snapshot()?.profile.id).models(),
    ),
    originals: originalsControl(peer),
    instructionPreview: instructionPreviewControl(peer, () => snapshot()?.profile.id),
    toolPreview: toolPreviewControl(peer, () => snapshot()?.profile.id),
  };
}
