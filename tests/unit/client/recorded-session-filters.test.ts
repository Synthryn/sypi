import { expect, it } from "vitest";
import {
  encodeRpcResponse,
  parseRpcEnvelope,
} from "../../../packages/protocol/src/rpc-envelope.ts";
import type { ControlValue } from "../../../packages/protocol/src/session-contract.ts";
import type { SessionFilter } from "../../../packages/runtime/src/storage/session-filter-pages.ts";
import type { PrivateLocalConnection } from "../../../packages/client/src/local-connection.ts";
import { createRemoteProfilePeer } from "../../../packages/client/src/remote-profile-peer.ts";

it("remote peer binds filtered session pages to the captured collection and requested filter", async () => {
  const scope = { runtimeId: "runtime", historyId: "history" };
  const filter = { profileId: null, recovery: null } satisfies SessionFilter;
  const sessions = Array.from({ length: 32 }, (_, index) => ({
    identity: {
      ...scope,
      sessionId: `session-${String(31 - index).padStart(2, "0")}`,
    },
    submissionId: `submission-${index}`,
    admissionSequence: String(index + 1),
    profileId: null,
    recovery: "pending",
  }));
  const firstRow = sessions[0];
  const lastRow = sessions.at(-1);
  if (!firstRow || !lastRow) throw new Error("session page fixture is empty");
  const page = {
    scope,
    filter,
    sessions,
    cursor: "signed-current",
    nextCursor: "signed-next",
    metadataTiming: "current-records",
  };
  const snapshot = {
    frame: `${JSON.stringify({
      kind: "snapshot",
      version: { major: 1, minor: 0 },
      identity: { ...scope, sessionId: "profile" },
      cursor: "0",
      state: {
        submissions: [],
        completedStreams: [],
        waitingApprovals: [],
        runtime: "quiescent",
      },
      recent: [],
    })}\n`,
    profile: { id: "profile", label: "Profile" },
    session: { id: "profile", homeProfileId: "profile" },
    profiles: [],
    providerLabel: "Offline",
    transcript: [],
  };
  let result: ControlValue = page;
  let rawResponse = false;
  let wrongResponseId = false;
  let remoteError = false;
  let holdFilteredReply = false;
  let releaseFilteredReply: (() => void) | undefined;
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
      if (request.method === "client.session.recorded.filtered.page" && holdFilteredReply)
        await new Promise<void>((resolve) => {
          releaseFilteredReply = resolve;
        });
      // Malformed wire fixtures must reach the real decoder, not fail in the encoder.
      if (rawResponse)
        return new TextEncoder().encode(
          `${JSON.stringify({ jsonrpc: "2.0", id: request.id, result })}\n`,
        );
      return encodeRpcResponse(
        wrongResponseId ? "foreign" : request.id,
        remoteError
          ? { error: { code: -32004, message: "private-sentinel" } }
          : { result: request.method === "client.runtime.open" ? snapshot : result },
      );
    },
    onFrame: () => () => {},
    close: async () => {},
  };
  const peer = createRemoteProfilePeer(connection);
  await peer.openWorkspace();
  const read = peer.pageFilteredRecordedSessions?.bind(peer);
  if (!read) throw new Error("filtered recorded sessions unavailable");

  expect(await read(filter)).toEqual(page);
  result = { ...page, cursor: "signed-next", nextCursor: null, sessions: [lastRow] };
  expect(await read(filter, "signed-next")).toEqual(result);
  expect(
    requests.filter(({ method }) => method === "client.session.recorded.filtered.page").slice(0, 2),
  ).toEqual([
    {
      method: "client.session.recorded.filtered.page",
      params: { filter },
    },
    {
      method: "client.session.recorded.filtered.page",
      params: { filter, cursor: "signed-next" },
    },
  ]);

  const exactFilter = { profileId: " saved-é ", recovery: "completed" } satisfies SessionFilter;
  const exactRow = {
    ...firstRow,
    profileId: " saved-é ",
    recovery: "completed",
  };
  result = {
    ...page,
    filter: exactFilter,
    sessions: [exactRow],
    cursor: "signed-exact",
    nextCursor: null,
  };
  expect(await read(exactFilter)).toEqual(result);
  expect(requests.at(-1)).toEqual({
    method: "client.session.recorded.filtered.page",
    params: { filter: exactFilter },
  });

  const beforeInvalidRequests = sends;
  for (const invalid of [
    { profileId: "bad\0profile", recovery: null },
    { profileId: "x".repeat(257), recovery: null },
    { profileId: "é".repeat(129), recovery: null },
    { profileId: null, recovery: "running" },
    { ...filter, namespace: "foreign" },
  ])
    await expect(read(invalid as unknown as SessionFilter)).rejects.toThrow(
      "invalid recorded session filter selection",
    );
  for (const cursor of ["", "\n", "x".repeat(16_385)])
    await expect(read(filter, cursor)).rejects.toThrow("invalid recorded session filter selection");
  expect(sends).toBe(beforeInvalidRequests);

  result = {
    ...page,
    cursor: "signed-captured",
    nextCursor: null,
    sessions: [lastRow],
  };
  const capturedFilter: {
    profileId: string | null;
    recovery: SessionFilter["recovery"];
  } = { profileId: null, recovery: null };
  holdFilteredReply = true;
  const captured = read(capturedFilter);
  capturedFilter.profileId = "changed-after-send";
  holdFilteredReply = false;
  releaseFilteredReply?.();
  expect(await captured).toMatchObject({ filter });
  expect(requests.at(-1)).toEqual({
    method: "client.session.recorded.filtered.page",
    params: { filter },
  });

  result = { ...page, cursor: "different", nextCursor: null, sessions: [firstRow] };
  expect(await read(filter)).toEqual(result);
  await expect(read(filter, "signed-current")).rejects.toThrow(
    "private runtime returned invalid recorded session filters",
  );

  for (const [label, invalid] of [
    ["filter mismatch", { ...page, filter: { profileId: "foreign", recovery: null } }],
    ["scope mismatch", { ...page, scope: { ...scope, runtimeId: "foreign" } }],
    ["metadata timing", { ...page, metadataTiming: "as-of-cut" }],
    ["unknown page field", { ...page, private: "hidden" }],
    ["invalid cursor", { ...page, cursor: "\n" }],
    ["repeated cursor", { ...page, nextCursor: "signed-current" }],
    ["empty continuation", { ...page, sessions: [], nextCursor: "empty-continuation" }],
    ["row limit", { ...page, sessions: [...sessions, firstRow] }],
    ["duplicate session", { ...page, sessions: [firstRow, firstRow], nextCursor: null }],
    ["session order", { ...page, sessions: sessions.toReversed(), nextCursor: null }],
    [
      "noncanonical sequence",
      { ...page, sessions: [{ ...firstRow, admissionSequence: "01" }], nextCursor: null },
    ],
    [
      "invalid recovery",
      { ...page, sessions: [{ ...firstRow, recovery: "running" }], nextCursor: null },
    ],
    [
      "unknown row field",
      { ...page, sessions: [{ ...firstRow, hidden: "content" }], nextCursor: null },
    ],
    [
      "session identifier byte limit",
      {
        ...page,
        sessions: [{ ...firstRow, identity: { ...firstRow.identity, sessionId: "é".repeat(129) } }],
        nextCursor: null,
      },
    ],
  ] satisfies readonly (readonly [string, ControlValue])[]) {
    result = invalid;
    await expect(read(filter), label).rejects.toThrow(
      "private runtime returned invalid recorded session filters",
    );
  }

  rawResponse = true;
  result = { ...page, nextCursor: null, sessions: [firstRow] };
  expect(await read(filter)).toEqual(result);
  for (const [label, invalid] of [
    [
      "ill-formed profile identifier wire string",
      { ...page, sessions: [{ ...firstRow, profileId: "\ud800" }], nextCursor: null },
    ],
    [
      "ill-formed session identifier wire string",
      {
        ...page,
        sessions: [{ ...firstRow, identity: { ...firstRow.identity, sessionId: "\ud800" } }],
        nextCursor: null,
      },
    ],
  ] satisfies readonly (readonly [string, ControlValue])[]) {
    result = invalid;
    await expect(read(filter), label).rejects.toThrow(/^recorded session filters unavailable$/u);
  }
  rawResponse = false;

  result = { ...page, cursor: "signed-current", nextCursor: null, sessions: [firstRow] };
  wrongResponseId = true;
  await expect(read(filter)).rejects.toThrow(/^recorded session filters unavailable$/u);
  wrongResponseId = false;
  remoteError = true;
  await expect(read(filter)).rejects.toThrow(/^recorded session filters unavailable$/u);
});
