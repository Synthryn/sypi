import assert from "node:assert/strict";
import { test } from "vitest";
import {
  parseSavedSessionRequests,
  savedSessionRequests,
} from "../../../../packages/runtime/src/usage/saved-requests.ts";
import type { JournalDiscoveryBatch } from "../../../../packages/runtime/src/storage/journal.ts";
import type { SavedSessionView } from "../../../../packages/runtime/src/storage/session-views.ts";

const identity = { runtimeId: "runtime", historyId: "history", sessionId: "profile" };
const discovery: JournalDiscoveryBatch = {
  submissions: [
    {
      scope: { identity, clientId: "client", submissionId: "failed" },
      admissionSequence: "1",
      recovery: "completed",
    },
    {
      scope: { identity, clientId: "client", submissionId: "interrupted" },
      admissionSequence: "3",
      recovery: "outcome-unknown",
    },
  ],
  truncated: false,
};
const view: SavedSessionView = {
  kind: "session-view",
  schemaVersion: 1,
  identity,
  clientId: "client",
  profileId: "profile",
  submissionId: "failed",
  sequence: "2",
  canonicalSequence: "2",
  status: "provider-failed",
  effectStatus: "completed",
  effects: [],
  text: "private-text-sentinel",
};

test("saved request catalog keeps journal recovery distinct from saved view status", () => {
  const result = savedSessionRequests(identity, "profile", "client", discovery, [view]);
  assert.deepEqual(result, {
    identity,
    profileId: "profile",
    truncated: false,
    requests: [
      {
        submissionId: "failed",
        admissionSequence: "1",
        recovery: "completed",
        viewStatus: "provider-failed",
      },
      {
        submissionId: "interrupted",
        admissionSequence: "3",
        recovery: "outcome-unknown",
        viewStatus: null,
      },
    ],
  });
  assert.ok(!JSON.stringify(result).includes("private-text-sentinel"));
  assert.deepEqual(parseSavedSessionRequests(result), result);
  for (const foreign of [
    { ...view, identity: { ...identity, sessionId: "foreign" } },
    { ...view, profileId: "foreign" },
    { ...view, clientId: "foreign" },
    { ...view, submissionId: "foreign" },
  ])
    assert.equal(
      savedSessionRequests(identity, "profile", "client", discovery, [foreign]).requests[0]
        ?.viewStatus,
      null,
    );
});

test("saved request catalog refuses foreign duplicate or malformed metadata with a permitted control", () => {
  const valid = savedSessionRequests(identity, "profile", "client", discovery, [view]);
  const first = valid.requests[0];
  assert.ok(first);
  // test-lint-allow vacuous-universal: iterates a fixed literal list of invalid projections.
  for (const invalid of [
    { ...valid, identity: null },
    { ...valid, identity: { ...identity, extra: true } },
    { ...valid, profileId: "" },
    { ...valid, extra: "private" },
    { ...valid, truncated: true },
    { ...valid, requests: [first, first] },
    { ...valid, requests: valid.requests.toReversed() },
    ...["0", "01", "-1", "1e3", "1".repeat(129)].map((admissionSequence) => ({
      ...valid,
      requests: [{ ...first, admissionSequence }],
    })),
    ...["", "bad\0id", "x".repeat(257)].map((submissionId) => ({
      ...valid,
      requests: [{ ...first, submissionId }],
    })),
    { ...valid, requests: [{ ...first, recovery: "provider-failed" }] },
    { ...valid, requests: [{ ...first, viewStatus: "terminal" }] },
    { ...valid, requests: [{ ...first, payload: "private" }] },
  ])
    assert.equal(parseSavedSessionRequests(invalid), null);
  const bounded = {
    ...valid,
    truncated: true,
    requests: Array.from({ length: 64 }, (_, index) => ({
      ...first,
      submissionId: `request-${index}`,
      admissionSequence: String(index + 1),
    })),
  };
  assert.deepEqual(parseSavedSessionRequests(bounded), bounded);
  assert.equal(
    parseSavedSessionRequests({
      ...bounded,
      requests: [
        ...bounded.requests,
        { ...first, submissionId: "overflow", admissionSequence: "65" },
      ],
    }),
    null,
  );
  const foreign = discovery.submissions.map((item) => ({
    ...item,
    scope: { ...item.scope, identity: { ...identity, sessionId: "foreign" } },
  }));
  assert.throws(() =>
    savedSessionRequests(identity, "profile", "client", { ...discovery, submissions: foreign }, []),
  );
  assert.throws(() => savedSessionRequests(identity, "profile", "foreign", discovery, []));
  const admitted = discovery.submissions[0];
  assert.ok(admitted);
  assert.throws(() =>
    savedSessionRequests(
      identity,
      "profile",
      "client",
      { ...discovery, submissions: [admitted, admitted] },
      [],
    ),
  );
  assert.throws(() => savedSessionRequests(identity, "profile", "client", discovery, [view, view]));
  assert.deepEqual(parseSavedSessionRequests(valid), valid);
});

test("saved request catalog lists a request whose view was stopped", () => {
  const stopped: SavedSessionView = { ...view, status: "stopped" };
  const result = savedSessionRequests(identity, "profile", "client", discovery, [stopped]);
  assert.equal(result.requests[0]?.viewStatus, "stopped");
});
