import assert from "node:assert/strict";
import test from "node:test";
import { testRender } from "@sytui/testing";
import type { ProfileGrants } from "../../../../packages/client/src/remote-profile-peer.ts";
import { createProfileGrantsView } from "./grants.tsx";

void test("profile grants list revokes displayed identity without changing active run owner", async () => {
  const snapshot: ProfileGrants = {
    profileId: "inactive-profile",
    incarnation: "incarnation",
    epoch: 3,
    legacySources: [],
    grants: [
      {
        id: "grant-7",
        schemaVersion: 1,
        profileId: "inactive-profile",
        scope: { kind: "workspace", workspaceId: "workspace" },
        family: "file",
        selector: {
          family: "file",
          operations: ["read"],
          resource: { kind: "exact", path: "src/note" },
        },
        status: "active",
        revision: 7,
        source: "manual",
        createdByConsentId: "consent",
        createdAt: "2026-10-22",
      },
    ],
  };
  const revoked: unknown[] = [];
  const view = createProfileGrantsView({
    profileId: "inactive-profile",
    onClose() {},
    peer: {
      listProfileGrants: async (profileId) => {
        assert.equal(profileId, "inactive-profile");
        return snapshot;
      },
      revokeProfileGrant: async (displayed, grant) => {
        revoked.push([displayed, grant]);
        if (revoked.length > 1)
          return {
            ...snapshot,
            epoch: 4,
            grants: snapshot.grants.map((row) => ({
              ...row,
              status: "revoked" as const,
              revision: row.revision + 1,
              revokedAt: "2026-10-22",
            })),
          };
        throw new Error("persistence unavailable");
      },
      migrateLegacyCommandGrant: async () => assert.fail("not migration"),
    },
  });
  const renderer = testRender(view.source, {
    viewport: { columns: 100, rows: 40 },
    actions: view.actions,
  });
  try {
    await renderer.user.idle();
    const retained = renderer.screen.getByRole("button", { name: "Revoke grant-7" });
    assert.ok((await renderer.user.clickTarget(retained)).ok);
    await renderer.user.idle();
    assert.deepEqual(revoked, [[snapshot, snapshot.grants[0]]]);
    assert.match(renderer.screen.captureText(), /Grant change unconfirmed/u);
    assert.match(renderer.screen.captureText(), /persistence unavailable/u);
    await renderer.user.clickTarget(retained);
    assert.equal(revoked.length, 1);
    assert.ok(
      (
        await renderer.user.clickTarget(
          renderer.screen.getByRole("button", { name: "Refresh grants" }),
        )
      ).ok,
    );
    await renderer.user.idle();
    assert.ok(renderer.screen.getByRole("button", { name: "Revoke grant-7" }));
    assert.ok(
      (
        await renderer.user.clickTarget(
          renderer.screen.getByRole("button", { name: "Revoke grant-7" }),
        )
      ).ok,
    );
    await renderer.user.idle();
    assert.equal(revoked.length, 2);
    assert.match(renderer.screen.captureText(), /Status: revoked/u);
    assert.equal(
      renderer.screen.getByRole("button", { name: "Revoke grant-7" }).node?.state.disabled,
      true,
    );
  } finally {
    renderer.dispose();
    view.dispose();
  }
});
