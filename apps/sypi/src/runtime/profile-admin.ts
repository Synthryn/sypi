import type { RemoteProfilePeerWithTransfer as Peer } from "../../../../packages/client/src/remote-profile-peer.ts";
import { inMemoryDestinations, peerDestinations, type DestinationsSource } from "./destinations.ts";
import { inMemoryGrants, peerGrants, type GrantsSource } from "./grants.ts";
import { inMemoryProfileEditor } from "./profile-editor-memory.ts";
import { peerProfileEditor } from "./profile-editor-peer.ts";
import type { ProfileEditorSource } from "./profile-editor.ts";
import { inMemoryTransfer, peerTransfer, type TransferSource } from "./profile-transfer.ts";

/** Everything the runtime keeps about profiles besides the one in use: catalog, grants, transfer, destinations. */
export interface ProfileAdmin {
  readonly editor: ProfileEditorSource;
  readonly grants: GrantsSource;
  readonly destinations: DestinationsSource;
  readonly transfer: TransferSource;
}

/** The runtime's profile administration over the private peer; `active` is the profile it serves now. */
export function peerProfileAdmin(peer: Peer, active: () => string | undefined): ProfileAdmin {
  return {
    editor: peerProfileEditor(peer, active),
    grants: peerGrants(peer, active),
    destinations: peerDestinations(peer),
    transfer: peerTransfer(peer),
  };
}

/** A single profile held in this process, for the scripted fixture. */
export function fixtureProfileAdmin(name: string): ProfileAdmin {
  return {
    editor: inMemoryProfileEditor({ profiles: [{ id: "default", name }], active: "default" }),
    grants: inMemoryGrants({ profile: "default" }),
    destinations: inMemoryDestinations(),
    transfer: inMemoryTransfer(),
  };
}
