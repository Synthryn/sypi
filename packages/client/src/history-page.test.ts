import { expect, it } from "vitest";
import { scriptedRemotePeer } from "../../../tests/helpers/remote-peer-transport.ts";

it("validates history response identity, cursor, bounds and correlation", async () => {
  const identity = { runtimeId: "runtime", historyId: "history", sessionId: "session" };
  const entry = {
    id: "history-1-0",
    messageId: "user-request",
    kind: "user",
    content: "saved question",
  };
  const page = {
    identity,
    profileId: "profile",
    cursor: "current",
    nextCursor: "older",
    entries: [entry],
  };
  const { peer, response, requests } = scriptedRemotePeer(page);
  const read = () => peer.pageSessionHistory?.(identity, "profile", "current", 2);
  expect(await read()).toEqual(page);
  expect(requests[0]).toEqual({
    method: "client.session.history.page",
    params: { ...identity, profileId: "profile", cursor: "current", limit: 2 },
  });
  for (const invalid of [
    ...["runtimeId", "historyId", "sessionId"].map((key) => ({
      ...page,
      identity: { ...identity, [key]: "foreign" },
    })),
    { ...page, profileId: "foreign" },
    { ...page, cursor: "wrong" },
    { ...page, nextCursor: "current" },
    { ...page, entries: [entry, entry] },
    {
      ...page,
      entries: Array.from({ length: 3 }, (_, index) => ({ ...entry, id: `entry-${index}` })),
    },
    { ...page, entries: [{ ...entry, content: "x".repeat(4097) }] },
    { ...page, entries: [{ ...entry, kind: "plugin" }] },
    { ...page, entries: [], nextCursor: "older" },
    { ...page, private: "hidden" },
  ]) {
    response.result = invalid;
    await expect(read()).rejects.toThrow("older history unavailable");
  }
  response.result = page;
  response.wrongId = true;
  await expect(read()).rejects.toThrow("older history unavailable");
  response.wrongId = false;
  response.remoteError = true;
  await expect(read()).rejects.toThrow("older history unavailable");
  response.remoteError = false;
  expect(await read()).toEqual(page);
  await expect(peer.pageSessionHistory?.(identity, "profile", undefined, 9)).rejects.toThrow(
    "invalid history selection",
  );
});
