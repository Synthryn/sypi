import { expect, it } from "vitest";
import { encodeRpcResponse, parseRpcEnvelope } from "../../protocol/src/rpc-envelope.ts";
import type { ControlValue } from "../../protocol/src/session-contract.ts";
import { parseRecordedReplyPreview } from "../../runtime/src/sessions/recorded-reply.ts";
import { createRemoteProfilePeer } from "./remote-profile-peer.ts";

it("remote peer binds recorded reply previews to the requested identity", async () => {
  const identity = { runtimeId: "runtime", historyId: "history", sessionId: "recorded" };
  const available = {
    identity,
    status: "available",
    submissionId: "request",
    profileId: "deleted-profile",
    admissionSequence: "12",
    text: "😀".repeat(1024),
    truncated: true,
  };
  let result: ControlValue = available;
  const peer = createRemoteProfilePeer({
    sendFrame: async (frame) => {
      const request = parseRpcEnvelope(frame);
      if (request.kind !== "request") throw new Error("expected request");
      expect(request.method).toBe("client.session.recorded.preview");
      expect(request.params).toEqual({ sessionId: "recorded" });
      return encodeRpcResponse(request.id, { result });
    },
    onFrame: () => () => {},
    close: async () => {},
  });
  expect(await peer.previewRecordedReply?.(identity)).toEqual(available);
  result = { ...available, text: "\ufeffcanonical text", truncated: false };
  expect(await peer.previewRecordedReply?.(identity)).toEqual(result);
  expect(parseRecordedReplyPreview(available)).toEqual(available);
  const malformedUnicode = { ...available, text: "\ud800" };
  expect(parseRecordedReplyPreview(malformedUnicode)).toBeUndefined();
  result = malformedUnicode;
  await expect(peer.previewRecordedReply?.(identity)).rejects.toThrow(
    "recorded reply preview unavailable",
  );
  for (const invalid of [
    { ...available, identity: { ...identity, historyId: "foreign" } },
    { ...available, identity: { ...identity, extra: "private" } },
    { ...available, raw: "private" },
    { ...available, text: `${available.text}a` },
    { ...available, admissionSequence: "01" },
    { ...available, profileId: null },
    { ...available, status: "unavailable" },
    { ...available, status: "unavailable", submissionId: null, text: null, truncated: false },
  ]) {
    result = invalid;
    await expect(peer.previewRecordedReply?.(identity)).rejects.toThrow(
      "invalid recorded reply preview",
    );
  }
  result = {
    identity,
    status: "unavailable",
    submissionId: null,
    profileId: null,
    admissionSequence: null,
    text: null,
    truncated: false,
  };
  expect(await peer.previewRecordedReply?.(identity)).toEqual(result);
});
