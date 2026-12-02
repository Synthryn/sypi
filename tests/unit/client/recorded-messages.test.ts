import { expect, it } from "vitest";
import { scriptedRemotePeer } from "../../helpers/remote-peer-transport.ts";
import { parseRecordedMessagePage } from "../../../packages/runtime/src/sessions/recorded-messages.ts";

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
  const { peer, response, requests } = scriptedRemotePeer(available);
  const read = () =>
    peer.pageRecordedMessages?.(identity, {
      submissionId: "saved-request",
      cursor: "signed-current",
    });
  expect(await read()).toEqual(available);
  expect(requests).toEqual([
    {
      method: "client.session.recorded.messages.page",
      params: {
        sessionId: "saved",
        submissionId: "saved-request",
        cursor: "signed-current",
      },
    },
  ]);
  const invalidUnicode = { ...available, messages: [{ ...part, text: "\ud800" }] };
  expect(parseRecordedMessagePage(invalidUnicode)).toBeUndefined();
  response.result = invalidUnicode;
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
    response.result = invalid;
    await expect(read()).rejects.toThrow("invalid recorded messages");
  }
  response.result = {
    identity,
    status: "unavailable",
    submissionId: null,
    profileId: null,
    admissionSequence: null,
    messages: [],
    cursor: null,
    nextCursor: null,
  };
  expect(await read()).toEqual(response.result);
  response.wrongId = true;
  await expect(read()).rejects.toThrow("recorded messages unavailable");
  expect(requests).toEqual(
    Array.from({ length: 22 }, () => ({
      method: "client.session.recorded.messages.page",
      params: {
        sessionId: "saved",
        submissionId: "saved-request",
        cursor: "signed-current",
      },
    })),
  );
});
