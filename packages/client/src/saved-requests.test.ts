import assert from "node:assert/strict";
import { test } from "vitest";
import { createRemoteProfilePeer } from "./remote-profile-peer.ts";
import { parseRpcEnvelope } from "../../protocol/src/rpc-envelope.ts";
import type { PrivateLocalConnection } from "./local-connection.ts";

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
  let reply: unknown = catalog;
  const requests: { method: string; params: unknown }[] = [];
  const connection: PrivateLocalConnection = {
    async sendFrame(frame) {
      const request = parseRpcEnvelope(frame);
      if (request.kind !== "request") throw new Error("request required");
      requests.push({ method: request.method, params: JSON.parse(JSON.stringify(request.params)) });
      return new TextEncoder().encode(
        JSON.stringify({ jsonrpc: "2.0", id: request.id, result: reply }) + "\n",
      );
    },
    onFrame: () => () => {},
    close: async () => {},
  };
  const peer = createRemoteProfilePeer(connection);
  const read = peer.getSavedSessionRequests?.bind(peer);
  assert.ok(read);
  assert.deepEqual(requests, []);
  assert.deepEqual(await read("profile-a"), catalog);
  assert.deepEqual(requests, [
    { method: "client.session.usage.requests.list", params: { profileId: "profile-a" } },
  ]);
  for (const invalid of [
    { ...catalog, profileId: "profile-b" },
    { ...catalog, identity: { runtimeId: "runtime", historyId: "history" } },
    { ...catalog, identity: { ...catalog.identity, sessionId: "profile-b" } },
    { ...catalog, requests: [{ ...catalog.requests[0], text: "private-sentinel" }] },
    { ...catalog, requests: [catalog.requests[0], catalog.requests[0]] },
  ]) {
    reply = invalid;
    await assert.rejects(read("profile-a"), /invalid saved session requests/u);
  }
  reply = catalog;
  assert.deepEqual(await read("profile-a"), catalog);
  assert.ok(
    requests.every(
      ({ method, params }) =>
        method === "client.session.usage.requests.list" &&
        JSON.stringify(params) === JSON.stringify({ profileId: "profile-a" }),
    ),
  );
});
