import assert from "node:assert/strict";
import { test } from "vitest";
import { scriptedRemotePeer } from "../../../tests/helpers/remote-peer-transport.ts";

test("remote peer reads a profile-bound saved request catalog without executing work", async () => {
  const catalog = {
    identity: { runtimeId: "runtime", historyId: "history", sessionId: "profile-a" },
    profileId: "profile-a",
    truncated: false,
    requests: [
      {
        submissionId: "saved",
        admissionSequence: "1",
        recovery: "completed",
        viewStatus: "provider-failed",
      },
    ],
  };
  const { peer, response, requests } = scriptedRemotePeer(catalog);
  const read = peer.getSavedSessionRequests?.bind(peer);
  assert.ok(read);
  assert.deepEqual(requests, []);
  assert.deepEqual(await read("profile-a"), catalog);
  assert.deepEqual(requests, [
    { method: "client.session.usage.requests.list", params: { profileId: "profile-a" } },
  ]);
  const [saved] = catalog.requests;
  assert.ok(saved);
  for (const invalid of [
    { ...catalog, profileId: "profile-b" },
    { ...catalog, identity: { runtimeId: "runtime", historyId: "history" } },
    { ...catalog, identity: { ...catalog.identity, sessionId: "profile-b" } },
    { ...catalog, requests: [{ ...saved, text: "private-sentinel" }] },
    { ...catalog, requests: [saved, saved] },
  ]) {
    response.result = invalid;
    await assert.rejects(read("profile-a"), /invalid saved session requests/u);
  }
  response.result = catalog;
  assert.deepEqual(await read("profile-a"), catalog);
  assert.ok(
    requests.every(
      ({ method, params }) =>
        method === "client.session.usage.requests.list" &&
        JSON.stringify(params) === JSON.stringify({ profileId: "profile-a" }),
    ),
  );
});
