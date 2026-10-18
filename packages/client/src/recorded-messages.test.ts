import { expect, it } from "vitest";
import { encodeRpcResponse, parseRpcEnvelope } from "../../protocol/src/rpc-envelope.ts";
import type { ControlValue } from "../../protocol/src/session-contract.ts";
import { createRemoteProfilePeer } from "./remote-profile-peer.ts";
import { parseRecordedMessagePage } from "../../runtime/src/sessions/recorded-messages.ts";

it("remote peer validates recorded message identity chunks and continuation", async () => {
  const identity = { runtimeId: "runtime", historyId: "history", sessionId: "saved" };
  const part = {
    sequence: "14",
    kind: "assistant-message",
    offset: 4096,
    text: "😀tail",
    final: true,
  };
  const available = {
    identity,
    status: "available",
    submissionId: "saved-request",
    profileId: "deleted-profile",
    admissionSequence: "12",
    messages: [part],
    cursor: "signed-current",
    nextCursor: null,
  };
  let result: ControlValue = available;
  let wrongResponseId = false;
  const peer = createRemoteProfilePeer({
    sendFrame: async (frame) => {
      const request = parseRpcEnvelope(frame);
      if (request.kind !== "request") throw new Error("expected request");
      expect(request.method).toBe("client.session.recorded.messages.page");
      expect(request.params).toEqual({
        sessionId: "saved",
        submissionId: "saved-request",
        cursor: "signed-current",
      });
      return encodeRpcResponse(wrongResponseId ? "foreign" : request.id, { result });
    },
    onFrame: () => () => {},
    close: async () => {},
  });
  const read = () =>
    peer.pageRecordedMessages?.(identity, {
      submissionId: "saved-request",
      cursor: "signed-current",
    });
  expect(await read()).toEqual(available);
  const invalidUnicode = { ...available, messages: [{ ...part, text: "\ud800" }] };
  expect(parseRecordedMessagePage(invalidUnicode)).toBeUndefined();
  result = invalidUnicode;
  await expect(read()).rejects.toThrow("recorded messages unavailable");
  for (const invalid of [
    { ...available, identity: { ...identity, runtimeId: "foreign" } },
    { ...available, identity: { ...identity, historyId: "foreign" } },
    { ...available, identity: { ...identity, sessionId: "foreign" } },
    { ...available, identity: { ...identity, extra: "private" } },
    { ...available, submissionId: "foreign" },
    { ...available, cursor: "different-cut" },
    { ...available, nextCursor: "signed-current" },
    { ...available, messages: [], nextCursor: "next" },
    { ...available, messages: [{ ...part, final: false }] },
    { ...available, messages: [{ ...part, text: "😀".repeat(1025) }] },
    {
      ...available,
      messages: [
        { ...part, final: false },
        { ...part, offset: 4096 },
      ],
    },
    {
      ...available,
      messages: [
        { ...part, final: false },
        { ...part, offset: 5000 },
      ],
    },
    { ...available, messages: [part, { ...part, offset: 8192 }] },
    {
      ...available,
      messages: Array.from({ length: 9 }, (_, index) => ({
        ...part,
        sequence: String(14 + index),
        offset: 0,
      })),
    },
    { ...available, messages: [{ ...part, raw: "private" }] },
    { ...available, admissionSequence: "01" },
    { ...available, raw: "private" },
    { ...available, status: "unavailable" },
  ]) {
    result = invalid;
    await expect(read()).rejects.toThrow("invalid recorded messages");
  }
  result = {
    identity,
    status: "unavailable",
    submissionId: null,
    profileId: null,
    admissionSequence: null,
    messages: [],
    cursor: null,
    nextCursor: null,
  };
  expect(await read()).toEqual(result);
  wrongResponseId = true;
  await expect(read()).rejects.toThrow("recorded messages unavailable");
});
