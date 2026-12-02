import { expect, it } from "vitest";
import { scriptedRemotePeer } from "../../helpers/remote-peer-transport.ts";
import { parseRecordedAdmissionPage } from "../../../packages/runtime/src/sessions/recorded-admissions.ts";

it("remote peer validates recorded admission pages and continuation identity", async () => {
  const identity = { runtimeId: "runtime", historyId: "history", sessionId: "saved" };
  const row = {
    submissionId: "saved-request",
    profileId: "deleted-profile",
    admissionSequence: "12",
    completion: "incomplete",
  };
  const page = {
    identity,
    admissions: [row],
    cursor: "current",
    nextCursor: "next",
    metadataTiming: "current-records",
  };
  const { peer, response, requests } = scriptedRemotePeer(page);
  const read = () => peer.pageRecordedAdmissions?.(identity, "current");
  expect(await read()).toEqual(page);
  expect(requests).toEqual([
    {
      method: "client.session.recorded.admissions.page",
      params: { sessionId: "saved", cursor: "current" },
    },
  ]);
  // test-lint-allow vacuous-universal: iterates a fixed literal list of invalid pages.
  for (const invalid of [
    ...["runtimeId", "historyId", "sessionId"].map((key) => ({
      ...page,
      identity: { ...identity, [key]: "foreign" },
    })),
    { ...page, identity: { ...identity, private: "hidden" } },
    { ...page, identity: { ...identity, sessionId: "x".repeat(257) } },
    { ...page, identity: { ...identity, sessionId: "x\0y" } },
    { ...page, cursor: "different" },
    { ...page, cursor: "x".repeat(16385) },
    { ...page, nextCursor: "current" },
    { ...page, nextCursor: "\n" },
    { ...page, admissions: [], nextCursor: "next" },
    { ...page, metadataTiming: "as-of-cut" },
    { ...page, private: "hidden" },
    { ...page, admissions: [{ ...row, content: "hidden" }] },
    { ...page, admissions: [{ ...row, admissionSequence: "01" }] },
    { ...page, admissions: [{ ...row, admissionSequence: "1".repeat(129) }] },
    { ...page, admissions: [{ ...row, completion: "running" }] },
    { ...page, admissions: [row, { ...row, admissionSequence: "11" }] },
    { ...page, admissions: [row, { ...row, submissionId: "other", admissionSequence: "13" }] },
    {
      ...page,
      admissions: Array.from({ length: 33 }, (_, index) => ({
        ...row,
        submissionId: String(index),
        admissionSequence: String(100 - index),
      })),
    },
  ]) {
    response.result = invalid;
    await expect(read()).rejects.toThrow("invalid recorded admissions");
  }
  response.result = { ...page, admissions: [], nextCursor: null };
  expect(await read()).toEqual(response.result);
  response.result = page;
  response.wrongId = true;
  await expect(read()).rejects.toThrow(/^recorded admissions unavailable$/u);
  response.wrongId = false;
  response.remoteError = true;
  await expect(read()).rejects.toThrow(/^recorded admissions unavailable$/u);
  response.remoteError = false;
  expect(await read()).toEqual(page);
  for (const invalid of [
    { ...page, identity: { ...identity, sessionId: "\ud800" } },
    { ...page, admissions: [{ ...row, profileId: "\ud800" }] },
  ]) {
    expect(parseRecordedAdmissionPage(invalid)).toBeUndefined();
    response.result = invalid;
    await expect(read()).rejects.toThrow("recorded admissions unavailable");
  }
  expect(
    parseRecordedAdmissionPage({ ...page, admissions: [{ ...row, profileId: "😀profile" }] }),
  ).toBeDefined();
  await expect(peer.pageRecordedAdmissions?.({ ...identity, sessionId: "\ud800" })).rejects.toThrow(
    "invalid recorded admission selection",
  );
  expect(requests).toEqual(
    Array.from({ length: 27 }, () => ({
      method: "client.session.recorded.admissions.page",
      params: { sessionId: "saved", cursor: "current" },
    })),
  );
});
