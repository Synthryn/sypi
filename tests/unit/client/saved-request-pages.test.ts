import assert from "node:assert/strict";
import { test } from "vitest";
import { createRemoteProfilePeer } from "../../../packages/client/src/remote-profile-peer.ts";
import { parseRpcEnvelope } from "../../../packages/protocol/src/rpc-envelope.ts";
import type { PrivateLocalConnection } from "../../../packages/client/src/local-connection.ts";

test("remote peer validates saved request pages and continuation identity", async () => {
  const identity = { runtimeId: "runtime", historyId: "history", sessionId: "saved" };
  const rows = Array.from({ length: 64 }, (_, index) => ({
    submissionId: `request-${64 - index}`,
    admissionSequence: String(64 - index),
    recovery: "completed",
    viewStatus: null,
  }));
  const page = {
    identity: { ...identity },
    profileId: "saved",
    requests: rows,
    cursor: "initial",
    nextCursor: "older",
    metadataTiming: "current-records",
  };
  let reply: unknown = page;
  let wrongId = false;
  let remoteError = false;
  let release: (() => void) | undefined;
  let pause: Promise<void> | undefined;
  const requests: { method: string; params: unknown }[] = [];
  const connection: PrivateLocalConnection = {
    async sendFrame(frame) {
      const request = parseRpcEnvelope(frame);
      if (request.kind !== "request") throw new Error("request required");
      requests.push({
        method: request.method,
        params: Object.fromEntries(Object.entries(request.params ?? {})),
      });
      await pause;
      return new TextEncoder().encode(
        JSON.stringify({
          jsonrpc: "2.0",
          id: wrongId ? "foreign" : request.id,
          ...(remoteError
            ? { error: { code: -32004, message: "private-sentinel" } }
            : { result: reply }),
        }) + "\n",
      );
    },
    onFrame: () => () => {},
    close: async () => {},
  };
  const peer = createRemoteProfilePeer(connection);
  const read = peer.pageSavedSessionRequests?.bind(peer);
  assert.ok(read);
  pause = new Promise<void>((resolve) => {
    release = resolve;
  });
  const mutable = { ...identity };
  const pending = read(mutable);
  mutable.historyId = "changed";
  mutable.sessionId = "changed";
  release?.();
  assert.deepEqual(await pending, page);
  pause = undefined;
  assert.deepEqual(requests, [
    { method: "client.session.usage.requests.page", params: { sessionId: "saved" } },
  ]);
  const continuation = {
    ...page,
    requests: [{ ...rows[0], submissionId: "oldest", admissionSequence: "1" }],
    cursor: "older",
    nextCursor: null,
  };
  reply = continuation;
  assert.deepEqual(await read(identity, "older"), continuation);
  assert.deepEqual(requests.at(-1)?.params, { sessionId: "saved", cursor: "older" });
  for (const invalid of [
    { ...continuation, identity: { ...identity, runtimeId: "foreign" } },
    { ...continuation, identity: { ...identity, historyId: "foreign" } },
    { ...continuation, identity: { ...identity, sessionId: "foreign" }, profileId: "foreign" },
    { ...continuation, cursor: "wrong" },
    { ...continuation, nextCursor: "next" },
    { ...continuation, metadataTiming: "as-of-cut" },
    { ...continuation, extra: true },
    { ...continuation, identity: { ...identity, extra: true } },
    { ...continuation, requests: [{ ...rows[0], text: "private-sentinel" }] },
    { ...continuation, requests: [rows[0], rows[0]] },
    { ...page, cursor: "older", requests: rows.toReversed() },
    { ...page, cursor: "older", nextCursor: "older" },
    { ...continuation, cursor: "\n" },
    { ...continuation, cursor: "x".repeat(16385) },
  ]) {
    reply = invalid;
    await assert.rejects(read(identity, "older"), /invalid saved request page/u);
  }
  reply = continuation;
  wrongId = true;
  await assert.rejects(read(identity, "older"), /^Error: saved request pages unavailable$/u);
  wrongId = false;
  remoteError = true;
  await assert.rejects(read(identity, "older"), /^Error: saved request pages unavailable$/u);
  remoteError = false;
  assert.deepEqual(await read(identity, "older"), continuation);
});
