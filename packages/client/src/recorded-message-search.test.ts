import { expect, it } from "vitest";
import { encodeRpcResponse, parseRpcEnvelope } from "../../protocol/src/rpc-envelope.ts";
import type { ControlValue } from "../../protocol/src/session-contract.ts";
import { parseRecordedMessageSearchPage } from "../../runtime/src/sessions/recorded-message-search.ts";
import type { PrivateLocalConnection } from "./local-connection.ts";
import { createRemoteProfilePeer } from "./remote-profile-peer.ts";

it("remote peer binds recorded message search responses and rejects malformed hits", async () => {
  const scope = { runtimeId: "runtime", historyId: "history" };
  const hit = {
    identity: { ...scope, sessionId: "saved-session" },
    submissionId: "saved-request",
    profileId: "deleted-profile",
    admissionSequence: "12",
    messageSequence: "14",
    kind: "assistant-message",
    excerpt: "A saved needle appears here.",
    excerptTruncated: false,
  };
  const page = {
    scope,
    query: "needle",
    hits: [hit],
    cursor: "signed-current",
    nextCursor: null,
  };
  let result: ControlValue = page;
  let wrongResponseId = false;
  let remoteError = false;
  let sends = 0;
  const requests: { method: string; params: unknown }[] = [];
  const connection: PrivateLocalConnection = {
    async sendFrame(frame) {
      sends++;
      const request = parseRpcEnvelope(frame);
      if (request.kind !== "request") throw new Error("expected request");
      requests.push({
        method: request.method,
        params: Object.fromEntries(Object.entries(request.params ?? {})),
      });
      return encodeRpcResponse(
        wrongResponseId ? "foreign" : request.id,
        remoteError ? { error: { code: -32004, message: "private-sentinel" } } : { result },
      );
    },
    onFrame: () => () => {},
    close: async () => {},
  };
  const peer = createRemoteProfilePeer(connection);
  if (!peer.searchRecordedMessages) throw new Error("recorded message search unavailable");
  const search = peer.searchRecordedMessages.bind(peer);

  expect(await search("needle")).toEqual(page);
  const continuation = { ...page, cursor: "signed-older" };
  result = continuation;
  expect(await search("needle", "signed-older")).toEqual(continuation);
  expect(requests).toEqual([
    {
      method: "client.session.recorded.messages.search",
      params: { query: "needle" },
    },
    {
      method: "client.session.recorded.messages.search",
      params: { query: "needle", cursor: "signed-older" },
    },
  ]);
  const spacedQuery = { ...page, query: " needle " };
  result = spacedQuery;
  expect(await search(" needle ")).toEqual(spacedQuery);
  expect(requests.at(-1)).toEqual({
    method: "client.session.recorded.messages.search",
    params: { query: " needle " },
  });

  for (const [query, cursor] of [
    ["", undefined],
    ["   ", undefined],
    ["bad\0query", undefined],
    ["x".repeat(257), undefined],
    ["needle", ""],
    ["needle", "\n"],
    ["needle", "x".repeat(16_385)],
  ] as const) {
    await expect(search(query, cursor)).rejects.toThrow(
      "invalid recorded message search selection",
    );
  }
  expect(sends).toBe(3);
  expect(
    parseRecordedMessageSearchPage({ ...page, hits: [{ ...hit, excerpt: "\ud800" }] }),
  ).toBeUndefined();

  for (const invalid of [
    { ...page, query: "different" },
    { ...page, scope: { ...scope, extra: true } },
    { ...page, extra: "private" },
    { ...page, hits: [{ ...hit, identity: { ...hit.identity, runtimeId: "foreign" } }] },
    { ...page, hits: [{ ...hit, identity: { ...hit.identity, historyId: "foreign" } }] },
    { ...page, hits: [{ ...hit, identity: { ...hit.identity, extra: true } }] },
    { ...page, hits: [{ ...hit, raw: "private" }] },
    { ...page, hits: [{ ...hit, excerpt: "x".repeat(241) }] },
    { ...page, hits: [{ ...hit, messageSequence: "01" }] },
    { ...page, hits: [hit, { ...hit, messageSequence: "14" }] },
    {
      ...page,
      hits: [
        { ...hit, messageSequence: "13" },
        { ...hit, submissionId: "older", messageSequence: "14" },
      ],
    },
    { ...page, hits: [hit], nextCursor: "more" },
    { ...page, nextCursor: "signed-current" },
  ]) {
    result = invalid;
    await expect(search("needle")).rejects.toThrow(
      "private runtime returned invalid recorded message search",
    );
  }
  result = { ...page, cursor: "different" };
  await expect(search("needle", "signed-current")).rejects.toThrow(
    "private runtime returned invalid recorded message search",
  );
  result = page;
  wrongResponseId = true;
  await expect(search("needle")).rejects.toThrow(/^recorded message search unavailable$/u);
  wrongResponseId = false;
  remoteError = true;
  await expect(search("needle")).rejects.toThrow(/^recorded message search unavailable$/u);
});
