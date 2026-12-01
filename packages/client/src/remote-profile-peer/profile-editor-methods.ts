import type { PeerContext } from "./peer-context.ts";
import type { RemoteProfilePeerWithTransfer } from "../remote-profile-peer.ts";

export function profileEditorMethods(
  ctx: PeerContext,
): Pick<
  RemoteProfilePeerWithTransfer,
  | "openProfileEditor"
  | "setSidebarLayout"
  | "saveProfileEditor"
  | "discardProfileEditor"
  | "getProfileEditorState"
> {
  const { guardedCall, foreground, editorStates } = ctx;
  return {
    openProfileEditor: (profileId, expectedGuard) =>
      guardedCall(
        "client.profile.open",
        profileId,
        expectedGuard === undefined ? {} : { expectedGuard },
      ),
    setSidebarLayout: (profileId, expectedGuard, sidebar) =>
      guardedCall("client.profile.appearance.settings.set", profileId, {
        expectedGuard,
        ...(sidebar === null ? { clear: ["sidebar"] } : { updates: { sidebar } }),
      }),
    saveProfileEditor: (profileId, expectedGuard) =>
      foreground(() => guardedCall("client.profile.save", profileId, { expectedGuard })),
    discardProfileEditor: (profileId, expectedGuard) =>
      guardedCall("client.profile.discard", profileId, { expectedGuard }),
    getProfileEditorState: (profileId) => editorStates.get(profileId),
  };
}
