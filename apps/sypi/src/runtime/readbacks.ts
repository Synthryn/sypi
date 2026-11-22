import type { RemoteProfilePeerWithProviderBindings } from "../../../../packages/client/src/remote-profile-peer.ts";
import type { RuntimeClientSnapshot } from "../../../../packages/client/src/snapshot.ts";
import { instructionPreviewControl } from "./instructions.ts";
import { originalsControl } from "./originals.ts";
import { savedRequestsControl } from "./saved-requests.ts";
import { usageControl } from "./catalog.ts";
import type { RuntimeControl } from "./control.ts";

/** The stored-evidence readbacks of a runtime: usage, saved requests, original outputs, instruction preview. */
export function readbackControls(
  peer: RemoteProfilePeerWithProviderBindings,
  snapshot: () => RuntimeClientSnapshot | undefined,
): Pick<RuntimeControl, "usage" | "savedRequests" | "originals" | "instructionPreview"> {
  return {
    usage: usageControl(peer, () => snapshot()?.profile.id),
    savedRequests: savedRequestsControl(peer, () => {
      const current = snapshot();
      return current === undefined
        ? undefined
        : { profileId: current.profile.id, identity: current.projection.identity };
    }),
    originals: originalsControl(peer),
    instructionPreview: instructionPreviewControl(peer, () => snapshot()?.profile.id),
  };
}
