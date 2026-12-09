import { describe, expect, it } from "vitest";
import { StaleProfileReply } from "../../../../packages/client/src/remote-profile-peer/peer-state.ts";
import { peerGrants } from "../../../../apps/sypi/src/runtime/grants.ts";

type Peer = Parameters<typeof peerGrants>[0];

const VIEW = { profileId: "p", revision: 1, grants: [] };

/** A peer whose first `superseded` replies to each read are replaced by a newer reader's, as when the editor reads the same profile. */
function peerSuperseding(superseded: number) {
  let lists = 0;
  let drafts = 0;
  const peer = {
    listProfileGrants: async () => {
      if (++lists <= superseded) throw new StaleProfileReply();
      return VIEW;
    },
    openDraft: async () => {
      if (++drafts <= superseded) throw new StaleProfileReply();
    },
    resolveDraft: () => ({ sections: { pluginConfiguration: { values: {} } } }),
  };
  return peer as unknown as Peer;
}

describe("peer grants", () => {
  it("lists the grants again when a newer read of the profile superseded the reply", async () => {
    expect(await peerGrants(peerSuperseding(2), () => "p").list("p")).toEqual({
      ok: true,
      view: VIEW,
    });
  });

  it("reads the unattended setting again when a newer read superseded the reply", async () => {
    expect(await peerGrants(peerSuperseding(2), () => "p").unattended("p")).toMatchObject({
      ok: true,
    });
  });

  it("shows the runtime's wording when every read is superseded", async () => {
    expect(await peerGrants(peerSuperseding(99), () => "p").list("p")).toMatchObject({
      ok: false,
      reason: expect.stringContaining("superseded"),
    });
  });
});
