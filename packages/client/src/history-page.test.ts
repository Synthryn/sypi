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
  // test-lint-allow vacuous-universal: iterates a fixed literal list of invalid pages.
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

it("retains canonical message metadata without treating saved status rows as anchors", async () => {
  const identity = { runtimeId: "runtime", historyId: "history", sessionId: "profile" };
  const entries = [
    {
      id: "assistant-stopped",
      kind: "assistant",
      status: "cancelled",
      title: "assistant",
      content: "Stopped before any reply",
    },
    {
      id: "user-saved",
      kind: "user",
      status: "completed",
      title: "you",
      content: "question",
      canonicalMessage: true,
    },
    {
      id: "assistant-saved",
      kind: "assistant",
      status: "completed",
      title: "assistant",
      content: "answer",
      canonicalMessage: true,
    },
  ];
  const workspace = {
    frame: `${JSON.stringify({ kind: "snapshot", version: { major: 1, minor: 0 }, identity, cursor: "0", state: { submissions: [], completedStreams: [], waitingApprovals: [], runtime: "unknown" }, recent: [] })}\n`,
    profile: { id: "profile", label: "Work" },
    profiles: [{ id: "profile", label: "Work", revision: "saved:1" }],
    providerLabel: "Offline",
    nextDestination: {
      profileId: "profile",
      status: "configured",
      family: "responses",
      model: "offline",
    },
    transcript: entries,
  };
  const { peer, response } = scriptedRemotePeer(workspace);
  expect((await peer.openWorkspace()).runtime.transcript).toEqual(entries);
  response.result = { ...workspace, transcript: [{ ...entries[0], canonicalMessage: "yes" }] };
  await expect(peer.openWorkspace()).rejects.toThrow(
    "private runtime returned invalid canonical message metadata",
  );
});
