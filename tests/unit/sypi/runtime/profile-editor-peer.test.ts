import { describe, expect, it, vi } from "vitest";
import { StaleProfileReply } from "../../../../packages/client/src/remote-profile-peer/peer-state.ts";
import { peerProfileEditor } from "../../../../apps/sypi/src/runtime/profile-editor-peer.ts";

// The context rows are not under test; their parser needs a full runtime value set.
vi.mock("../../../../packages/runtime/src/profiles/context-settings.ts", () => ({
  contextSettings: () => ({}),
}));

type Peer = Parameters<typeof peerProfileEditor>[0];

/** A peer whose first `superseded` draft reads are replaced by a newer reader's, as when two panels read one profile. */
function peerSuperseding(superseded: number) {
  let reads = 0;
  const values = { text: "" };
  const section = { values };
  const peer = {
    loadDraft: async () => {
      if (++reads <= superseded) throw new StaleProfileReply();
      return {};
    },
    openProfileEditor: async () => undefined,
    resolveDraft: () => ({
      sections: {
        authReferences: section,
        skills: section,
        instructions: section,
        context: section,
        pluginConfiguration: section,
      },
    }),
    getDraftName: () => "Default",
    hasUnsavedChanges: () => false,
    getInstructionsSourceKind: () => undefined,
    getInstructionsFollowSourceId: () => undefined,
    getAuthReferencesSourceKind: () => undefined,
    getAuthReferencesFollowSourceId: () => undefined,
    getPluginConfigurationSourceKind: () => undefined,
    getPluginConfigurationFollowSourceId: () => undefined,
  };
  return peer as unknown as Peer;
}

describe("peer profile editor", () => {
  it("reads a profile again when a newer read of it superseded this one", async () => {
    const opened = await peerProfileEditor(peerSuperseding(2), () => "p").open("p");
    expect(opened).toEqual({ ok: true, draft: expect.anything() });
  });

  it("gives up with the runtime's wording when every read is superseded", async () => {
    const opened = await peerProfileEditor(peerSuperseding(99), () => "p").open("p");
    expect(opened).toMatchObject({ ok: false, reason: expect.stringContaining("superseded") });
  });
});
