import { expect, it } from "vitest";
import { scriptedRemotePeer } from "../../helpers/remote-peer-transport.ts";
import { parseRecordedReplyPreview } from "../../../packages/runtime/src/sessions/recorded-reply.ts";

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
  const { peer, response, requests } = scriptedRemotePeer(available);
  expect(await peer.previewRecordedReply?.(identity)).toEqual(available);
  expect(requests).toEqual([
    { method: "client.session.recorded.preview", params: { sessionId: "recorded" } },
  ]);
  response.result = { ...available, text: "\ufeffcanonical text", truncated: false };
  expect(await peer.previewRecordedReply?.(identity)).toEqual(response.result);
  expect(parseRecordedReplyPreview(available)).toEqual(available);
  const malformedUnicode = { ...available, text: "\ud800" };
  expect(parseRecordedReplyPreview(malformedUnicode)).toBeUndefined();
  response.result = malformedUnicode;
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
    response.result = invalid;
    await expect(peer.previewRecordedReply?.(identity)).rejects.toThrow(
      "invalid recorded reply preview",
    );
  }
  response.result = {
    identity,
    status: "unavailable",
    submissionId: null,
    profileId: null,
    admissionSequence: null,
    text: null,
    truncated: false,
  };
  expect(await peer.previewRecordedReply?.(identity)).toEqual(response.result);
  expect(requests).toEqual(
    Array.from({ length: 12 }, () => ({
      method: "client.session.recorded.preview",
      params: { sessionId: "recorded" },
    })),
  );
});
