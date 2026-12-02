import { expect, it } from "vitest";
import { parseTodoPhases } from "../../../packages/protocol/src/event-decode.ts";
import { replayEventProjection } from "../../../packages/protocol/src/event-projection.ts";
import {
  type LifecycleEvent,
  type EventProjectionSnapshot,
} from "../../../packages/protocol/src/event-contract.ts";

const encoder = new TextEncoder();
const snapshotFrame = encoder.encode(
  '{"kind":"snapshot","version":{"major":1,"minor":0},"identity":{"runtimeId":"runtime-1","historyId":"history-1","sessionId":"session-1"},"cursor":"9007199254740992","state":{"submissions":[],"completedStreams":[],"waitingApprovals":[],"runtime":"unknown"},"recent":[]}\n',
);

const started = encoder.encode(
  '{"kind":"event","version":{"major":1,"minor":0},"identity":{"runtimeId":"runtime-1","historyId":"history-1","sessionId":"session-1"},"cursor":"9007199254740993","event":{"kind":"submission.accepted","clientId":"client-1","submissionId":"s-started","disposition":"started","execution":{"profileId":"profile-1","runId":"run-1","generation":"generation-1","configRevision":"revision-1"}}}\n',
);
const startedReordered = encoder.encode(
  '{"event":{"execution":{"configRevision":"revision-1","generation":"generation-1","runId":"run-1","profileId":"profile-1"},"disposition":"started","submissionId":"s-started","clientId":"client-1","kind":"submission.accepted"},"cursor":"9007199254740993","identity":{"sessionId":"session-1","historyId":"history-1","runtimeId":"runtime-1"},"version":{"minor":0,"major":1},"kind":"event"}\n',
);
const queued = encoder.encode(
  '{"kind":"event","version":{"major":1,"minor":0},"identity":{"runtimeId":"runtime-1","historyId":"history-1","sessionId":"session-1"},"cursor":"9007199254740994","event":{"kind":"submission.accepted","clientId":"client-1","submissionId":"s-queued","disposition":"queued","execution":{"profileId":"profile-1","runId":"run-2","generation":"generation-1","configRevision":"revision-1"}}}\n',
);
const handled = encoder.encode(
  '{"kind":"event","version":{"major":1,"minor":0},"identity":{"runtimeId":"runtime-1","historyId":"history-1","sessionId":"session-1"},"cursor":"9007199254740995","event":{"kind":"submission.accepted","clientId":"client-1","submissionId":"s-handled","disposition":"handled","execution":null}}\n',
);
const approval = encoder.encode(
  '{"kind":"event","version":{"major":1,"minor":0},"identity":{"runtimeId":"runtime-1","historyId":"history-1","sessionId":"session-1"},"cursor":"9007199254740996","event":{"kind":"approval.waiting","approvalId":"approval-1","clientId":"client-1","submissionId":"s-started","execution":{"profileId":"profile-1","runId":"run-1","generation":"generation-1","configRevision":"revision-1"}}}\n',
);
const active = encoder.encode(
  '{"kind":"event","version":{"major":1,"minor":0},"identity":{"runtimeId":"runtime-1","historyId":"history-1","sessionId":"session-1"},"cursor":"9007199254740997","event":{"kind":"runtime.quiescence","state":"active"}}\n',
);
const streamComplete = encoder.encode(
  '{"kind":"event","version":{"major":1,"minor":0},"identity":{"runtimeId":"runtime-1","historyId":"history-1","sessionId":"session-1"},"cursor":"9007199254740998","event":{"kind":"stream.completed","execution":{"profileId":"profile-1","runId":"run-1","generation":"generation-1","configRevision":"revision-1"}}}\n',
);
const handledTerminal = encoder.encode(
  '{"kind":"event","version":{"major":1,"minor":0},"identity":{"runtimeId":"runtime-1","historyId":"history-1","sessionId":"session-1"},"cursor":"9007199254740999","event":{"kind":"submission.terminal","clientId":"client-1","submissionId":"s-handled","outcome":"completed"}}\n',
);
const queuedStreamComplete = encoder.encode(
  '{"kind":"event","version":{"major":1,"minor":0},"identity":{"runtimeId":"runtime-1","historyId":"history-1","sessionId":"session-1"},"cursor":"9007199254741000","event":{"kind":"stream.completed","execution":{"profileId":"profile-1","runId":"run-2","generation":"generation-1","configRevision":"revision-1"}}}\n',
);

const receiptEvent =
  '{"kind":"event","version":{"major":1,"minor":0},"identity":{"runtimeId":"runtime-1","historyId":"history-1","sessionId":"session-1"},"cursor":"1","event":{"kind":"submission.accepted","clientId":"client-1","submissionId":"s-receipt","disposition":"started","execution":{"profileId":"profile-1","runId":"run-receipt","generation":"generation-1","configRevision":"revision-1"}}}';
const invalidReceiptSnapshot = encoder.encode(
  `{"kind":"snapshot","version":{"major":1,"minor":0},"identity":{"runtimeId":"runtime-1","historyId":"history-1","sessionId":"session-1"},"cursor":"1","state":{"submissions":[],"completedStreams":[],"waitingApprovals":[],"runtime":"unknown"},"recent":[${receiptEvent}]}\n`,
);
const validReceiptSnapshot = encoder.encode(
  `{"kind":"snapshot","version":{"major":1,"minor":0},"identity":{"runtimeId":"runtime-1","historyId":"history-1","sessionId":"session-1"},"cursor":"1","state":{"submissions":[{"clientId":"client-1","submissionId":"s-receipt","disposition":"started","execution":{"profileId":"profile-1","runId":"run-receipt","generation":"generation-1","configRevision":"revision-1"},"terminal":null}],"completedStreams":[],"waitingApprovals":[],"runtime":"unknown"},"recent":[${receiptEvent}]}\n`,
);
const receiptDuplicate = encoder.encode(`${receiptEvent}\n`);
const queuedReceiptAccepted =
  '{"kind":"event","version":{"major":1,"minor":0},"identity":{"runtimeId":"runtime-1","historyId":"history-1","sessionId":"session-1"},"cursor":"1","event":{"kind":"submission.accepted","clientId":"client-1","submissionId":"s-queued-receipt","disposition":"queued","execution":{"profileId":"profile-1","runId":"run-queued-receipt","generation":"generation-1","configRevision":"revision-1"}}}';
const queuedReceiptComplete =
  '{"kind":"event","version":{"major":1,"minor":0},"identity":{"runtimeId":"runtime-1","historyId":"history-1","sessionId":"session-1"},"cursor":"2","event":{"kind":"stream.completed","execution":{"profileId":"profile-1","runId":"run-queued-receipt","generation":"generation-1","configRevision":"revision-1"}}}';
const queuedStreamSnapshot = encoder.encode(
  `{"kind":"snapshot","version":{"major":1,"minor":0},"identity":{"runtimeId":"runtime-1","historyId":"history-1","sessionId":"session-1"},"cursor":"2","state":{"submissions":[{"clientId":"client-1","submissionId":"s-queued-receipt","disposition":"queued","execution":{"profileId":"profile-1","runId":"run-queued-receipt","generation":"generation-1","configRevision":"revision-1"},"terminal":null}],"completedStreams":[{"profileId":"profile-1","runId":"run-queued-receipt","generation":"generation-1","configRevision":"revision-1"}],"waitingApprovals":[],"runtime":"unknown"},"recent":[${queuedReceiptAccepted},${queuedReceiptComplete}]}\n`,
);
const queuedReceiptDuplicate = encoder.encode(`${queuedReceiptComplete}\n`);
const terminalReceiptAccepted =
  '{"kind":"event","version":{"major":1,"minor":0},"identity":{"runtimeId":"runtime-1","historyId":"history-1","sessionId":"session-1"},"cursor":"1","event":{"kind":"submission.accepted","clientId":"client-1","submissionId":"s-terminal-receipt","disposition":"started","execution":{"profileId":"profile-1","runId":"run-terminal-receipt","generation":"generation-1","configRevision":"revision-1"}}}';
const terminalReceiptCompleted =
  '{"kind":"event","version":{"major":1,"minor":0},"identity":{"runtimeId":"runtime-1","historyId":"history-1","sessionId":"session-1"},"cursor":"2","event":{"kind":"submission.terminal","clientId":"client-1","submissionId":"s-terminal-receipt","outcome":"completed"}}';
const invalidTerminalSnapshot = encoder.encode(
  `{"kind":"snapshot","version":{"major":1,"minor":0},"identity":{"runtimeId":"runtime-1","historyId":"history-1","sessionId":"session-1"},"cursor":"1","state":{"submissions":[{"clientId":"client-1","submissionId":"s-terminal-receipt","disposition":"started","execution":{"profileId":"profile-1","runId":"run-terminal-receipt","generation":"generation-1","configRevision":"revision-1"},"terminal":"completed"}],"completedStreams":[],"waitingApprovals":[],"runtime":"unknown"},"recent":[${terminalReceiptAccepted}]}\n`,
);
const validTerminalSnapshot = encoder.encode(
  `{"kind":"snapshot","version":{"major":1,"minor":0},"identity":{"runtimeId":"runtime-1","historyId":"history-1","sessionId":"session-1"},"cursor":"2","state":{"submissions":[{"clientId":"client-1","submissionId":"s-terminal-receipt","disposition":"started","execution":{"profileId":"profile-1","runId":"run-terminal-receipt","generation":"generation-1","configRevision":"revision-1"},"terminal":"completed"}],"completedStreams":[],"waitingApprovals":[],"runtime":"unknown"},"recent":[${terminalReceiptAccepted},${terminalReceiptCompleted}]}\n`,
);
const terminalReceiptDuplicate = encoder.encode(`${terminalReceiptCompleted}\n`);

function requireApplied(result: ReturnType<typeof replayEventProjection>) {
  if (result.status !== "applied")
    throw new Error(`expected applied projection, got ${result.status}`);
  return result;
}

it("replay reconstructs dispositions without resubmitting work", () => {
  const accepted = requireApplied(
    replayEventProjection(snapshotFrame, [started, startedReordered, queued, handled]),
  );
  expect(accepted.duplicates).toBe(1);
  expect(accepted.projection.cursor).toBe("9007199254740995");
  expect(
    accepted.projection.submissions.map(
      ({ clientId, submissionId, disposition, execution, terminal }) => ({
        clientId,
        submissionId,
        disposition,
        execution,
        terminal,
      }),
    ),
  ).toEqual([
    {
      clientId: "client-1",
      submissionId: "s-started",
      disposition: "started",
      execution: {
        profileId: "profile-1",
        runId: "run-1",
        generation: "generation-1",
        configRevision: "revision-1",
      },
      terminal: null,
    },
    {
      clientId: "client-1",
      submissionId: "s-queued",
      disposition: "queued",
      execution: {
        profileId: "profile-1",
        runId: "run-2",
        generation: "generation-1",
        configRevision: "revision-1",
      },
      terminal: null,
    },
    {
      clientId: "client-1",
      submissionId: "s-handled",
      disposition: "handled",
      execution: null,
      terminal: null,
    },
  ]);
  expect(accepted.projection.completedStreams).toEqual([]);
  expect(accepted.projection.waitingApprovals).toEqual([]);
  expect(accepted.projection.runtime).toBe("unknown");

  const reconstructed = requireApplied(
    replayEventProjection(snapshotFrame, [
      started,
      queued,
      handled,
      approval,
      active,
      streamComplete,
      handledTerminal,
      queuedStreamComplete,
    ]),
  );
  const projection = reconstructed.projection;
  expect(projection.cursor).toBe("9007199254741000");
  expect(
    projection.submissions.find(({ submissionId }) => submissionId === "s-started")?.terminal,
  ).toBeNull();
  expect(
    projection.submissions.find(({ submissionId }) => submissionId === "s-queued")?.terminal,
  ).toBeNull();
  expect(
    projection.submissions.find(({ submissionId }) => submissionId === "s-queued")?.disposition,
  ).toBe("queued");
  expect(
    projection.submissions.find(({ submissionId }) => submissionId === "s-handled")?.terminal,
  ).toBe("completed");
  expect(projection.completedStreams).toEqual([
    {
      profileId: "profile-1",
      runId: "run-1",
      generation: "generation-1",
      configRevision: "revision-1",
    },
    {
      profileId: "profile-1",
      runId: "run-2",
      generation: "generation-1",
      configRevision: "revision-1",
    },
  ]);
  expect(projection.waitingApprovals).toEqual([
    {
      approvalId: "approval-1",
      submissionId: "s-started",
      clientId: "client-1",
      execution: {
        profileId: "profile-1",
        runId: "run-1",
        generation: "generation-1",
        configRevision: "revision-1",
      },
    },
  ]);
  expect(projection.runtime).toBe("active");

  expect(replayEventProjection(invalidReceiptSnapshot, [receiptDuplicate])).toEqual({
    status: "rejected",
    reason: "invalid-snapshot",
  });
  const receiptReplay = requireApplied(
    replayEventProjection(validReceiptSnapshot, [receiptDuplicate]),
  );
  expect(receiptReplay.duplicates).toBe(1);
  expect(receiptReplay.projection.submissions).toEqual([
    {
      clientId: "client-1",
      submissionId: "s-receipt",
      disposition: "started",
      execution: {
        profileId: "profile-1",
        runId: "run-receipt",
        generation: "generation-1",
        configRevision: "revision-1",
      },
      terminal: null,
    },
  ]);
  const queuedSnapshotReplay = requireApplied(
    replayEventProjection(queuedStreamSnapshot, [queuedReceiptDuplicate]),
  );
  expect(queuedSnapshotReplay.duplicates).toBe(1);
  expect(queuedSnapshotReplay.projection.submissions[0]?.disposition).toBe("queued");
  expect(queuedSnapshotReplay.projection.completedStreams).toEqual([
    {
      profileId: "profile-1",
      runId: "run-queued-receipt",
      generation: "generation-1",
      configRevision: "revision-1",
    },
  ]);
  expect(
    replayEventProjection(invalidTerminalSnapshot, [
      encoder.encode(`${terminalReceiptAccepted}\n`),
    ]),
  ).toEqual({
    status: "rejected",
    reason: "invalid-snapshot",
  });
  const terminalSnapshotReplay = requireApplied(
    replayEventProjection(validTerminalSnapshot, [terminalReceiptDuplicate]),
  );
  expect(terminalSnapshotReplay.duplicates).toBe(1);
  expect(terminalSnapshotReplay.projection.submissions[0]?.terminal).toBe("completed");

  const quiescentOnly = requireApplied(
    replayEventProjection(snapshotFrame, [
      encoder.encode(
        '{"kind":"event","version":{"major":1,"minor":0},"identity":{"runtimeId":"runtime-1","historyId":"history-1","sessionId":"session-1"},"cursor":"9007199254740993","event":{"kind":"runtime.quiescence","state":"quiescent"}}\n',
      ),
    ]),
  );
  expect(quiescentOnly.projection.runtime).toBe("quiescent");
  expect(quiescentOnly.projection.submissions).toEqual([]);
  expect(quiescentOnly.projection.completedStreams).toEqual([]);

  const changedDuplicate = encoder.encode(
    '{"kind":"event","version":{"major":1,"minor":0},"identity":{"runtimeId":"runtime-1","historyId":"history-1","sessionId":"session-1"},"cursor":"9007199254740993","event":{"kind":"submission.accepted","clientId":"client-1","submissionId":"s-started","disposition":"queued","execution":{"profileId":"profile-1","runId":"run-1","generation":"generation-1","configRevision":"revision-1"}}}\n',
  );
  expect(replayEventProjection(snapshotFrame, [started, changedDuplicate])).toEqual({
    status: "conflict",
    reason: "cursor-payload-mismatch",
  });

  const unmatchedStream = encoder.encode(
    '{"kind":"event","version":{"major":1,"minor":0},"identity":{"runtimeId":"runtime-1","historyId":"history-1","sessionId":"session-1"},"cursor":"9007199254740993","event":{"kind":"stream.completed","execution":{"profileId":"profile-1","runId":"run-unmatched","generation":"generation-1","configRevision":"revision-1"}}}\n',
  );
  expect(replayEventProjection(snapshotFrame, [unmatchedStream])).toEqual({
    status: "conflict",
    reason: "lifecycle-conflict",
  });

  const staleCursor = encoder.encode(
    '{"kind":"event","version":{"major":1,"minor":0},"identity":{"runtimeId":"runtime-1","historyId":"history-1","sessionId":"session-1"},"cursor":"9007199254740992","event":{"kind":"runtime.quiescence","state":"active"}}\n',
  );
  expect(replayEventProjection(snapshotFrame, [staleCursor])).toEqual({
    status: "repair-required",
    reason: "stale-cursor",
  });

  const staleHistory = encoder.encode(
    '{"kind":"event","version":{"major":1,"minor":0},"identity":{"runtimeId":"runtime-1","historyId":"history-restored","sessionId":"session-1"},"cursor":"9007199254740993","event":{"kind":"runtime.quiescence","state":"active"}}\n',
  );
  expect(replayEventProjection(snapshotFrame, [staleHistory])).toEqual({
    status: "repair-required",
    reason: "history-mismatch",
  });

  const staleRuntime = encoder.encode(
    '{"kind":"event","version":{"major":1,"minor":0},"identity":{"runtimeId":"runtime-replaced","historyId":"history-1","sessionId":"session-1"},"cursor":"9007199254740993","event":{"kind":"runtime.quiescence","state":"active"}}\n',
  );
  expect(replayEventProjection(snapshotFrame, [staleRuntime])).toEqual({
    status: "repair-required",
    reason: "runtime-mismatch",
  });

  const staleSession = encoder.encode(
    '{"kind":"event","version":{"major":1,"minor":0},"identity":{"runtimeId":"runtime-1","historyId":"history-1","sessionId":"session-replaced"},"cursor":"9007199254740993","event":{"kind":"runtime.quiescence","state":"active"}}\n',
  );
  expect(replayEventProjection(snapshotFrame, [staleSession])).toEqual({
    status: "repair-required",
    reason: "session-mismatch",
  });

  const gap = encoder.encode(
    '{"kind":"event","version":{"major":1,"minor":0},"identity":{"runtimeId":"runtime-1","historyId":"history-1","sessionId":"session-1"},"cursor":"9007199254740994","event":{"kind":"runtime.quiescence","state":"active"}}\n',
  );
  expect(replayEventProjection(snapshotFrame, [gap])).toEqual({
    status: "repair-required",
    reason: "cursor-gap",
  });

  const unsupportedMajor = encoder.encode(
    '{"kind":"event","version":{"major":2,"minor":0},"identity":{"runtimeId":"runtime-1","historyId":"history-1","sessionId":"session-1"},"cursor":"9007199254740993","event":{"kind":"runtime.quiescence","state":"active"}}\n',
  );
  expect(replayEventProjection(snapshotFrame, [unsupportedMajor])).toEqual({
    status: "repair-required",
    reason: "unsupported-major",
  });

  const unknownAuthorityField = encoder.encode(
    '{"kind":"event","version":{"major":1,"minor":0},"identity":{"runtimeId":"runtime-1","historyId":"history-1","sessionId":"session-1"},"cursor":"9007199254740993","event":{"kind":"runtime.quiescence","state":"active","permission":"admin"}}\n',
  );
  expect(replayEventProjection(snapshotFrame, [unknownAuthorityField])).toEqual({
    status: "rejected",
    reason: "invalid-event",
  });

  const missingExecution = encoder.encode(
    '{"kind":"event","version":{"major":1,"minor":0},"identity":{"runtimeId":"runtime-1","historyId":"history-1","sessionId":"session-1"},"cursor":"9007199254740993","event":{"kind":"submission.accepted","clientId":"client-1","submissionId":"s-handled","disposition":"handled"}}\n',
  );
  expect(replayEventProjection(snapshotFrame, [missingExecution])).toEqual({
    status: "rejected",
    reason: "invalid-event",
  });

  expect(replayEventProjection(snapshotFrame, Array(129).fill(active))).toEqual({
    status: "rejected",
    reason: "limit-exceeded",
  });

  for (const result of [
    replayEventProjection(snapshotFrame, [staleCursor]),
    replayEventProjection(snapshotFrame, [staleHistory]),
    replayEventProjection(snapshotFrame, [staleRuntime]),
    replayEventProjection(snapshotFrame, [staleSession]),
    replayEventProjection(snapshotFrame, [gap]),
  ]) {
    expect(result.status).toBe("repair-required");
    expect(result).not.toHaveProperty("projection");
  }
});

it("queued started and approval resolved replay consistently", () => {
  const execution = {
    profileId: "profile-a",
    runId: "run-a",
    generation: "generation-a",
    configRevision: "revision-a",
  };
  const identity = { runtimeId: "runtime-a", historyId: "history-a", sessionId: "session-a" };
  const version = { major: 1, minor: 1 };
  const initial: EventProjectionSnapshot = {
    kind: "snapshot",
    version,
    identity,
    cursor: "0",
    state: { submissions: [], completedStreams: [], waitingApprovals: [], runtime: "unknown" },
    recent: [],
  };
  const wire = (value: unknown) => encoder.encode(`${JSON.stringify(value)}\n`);
  const events: LifecycleEvent[] = [
    {
      kind: "submission.accepted",
      clientId: "client-1",
      submissionId: "first",
      disposition: "queued",
      execution,
    },
    { kind: "submission.started", clientId: "client-1", submissionId: "first", execution },
    {
      kind: "approval.waiting",
      clientId: "client-1",
      submissionId: "first",
      approvalId: "approval-a",
      execution,
    },
    {
      kind: "approval.resolved",
      clientId: "client-1",
      submissionId: "first",
      approvalId: "approval-a",
      execution,
      decision: "approved",
    },
    {
      kind: "submission.terminal",
      clientId: "client-1",
      submissionId: "first",
      outcome: "completed",
    },
    {
      kind: "submission.accepted",
      clientId: "client-1",
      submissionId: "second",
      disposition: "queued",
      execution: { ...execution, runId: "run-b" },
    },
    { kind: "submission.suspended", clientId: "client-1", submissionId: "second" },
    { kind: "submission.resumed", clientId: "client-1", submissionId: "second" },
    { kind: "submission.removed", clientId: "client-1", submissionId: "second" },
  ];
  const envelopes = events.map((event, index) => ({
    kind: "event",
    version,
    identity,
    cursor: String(index + 1),
    event,
  }));
  const frames = envelopes.map(wire);
  const result = requireApplied(replayEventProjection(wire(initial), frames));
  expect(result.projection.waitingApprovals).toEqual([]);
  expect(result.projection.submissions).toEqual([
    {
      clientId: "client-1",
      submissionId: "first",
      disposition: "started",
      execution,
      terminal: "completed",
    },
    {
      clientId: "client-1",
      submissionId: "second",
      disposition: "queued",
      execution: { ...execution, runId: "run-b" },
      terminal: "cancelled",
    },
  ]);
  const snapshot = {
    ...initial,
    cursor: result.projection.cursor,
    state: {
      submissions: result.projection.submissions,
      completedStreams: result.projection.completedStreams,
      waitingApprovals: result.projection.waitingApprovals,
      runtime: result.projection.runtime,
    },
    recent: result.projection.recent,
  };
  expect(requireApplied(replayEventProjection(wire(snapshot), frames)).duplicates).toBe(
    frames.length,
  );
  const wrongTarget = {
    ...envelopes[3],
    event: { ...events[3], execution: { ...execution, runId: "wrong-run" } },
  };
  expect(replayEventProjection(wire(initial), [...frames.slice(0, 3), wire(wrongTarget)])).toEqual({
    status: "conflict",
    reason: "lifecycle-conflict",
  });
  expect(
    replayEventProjection(wire(initial), [
      ...frames.slice(0, 3),
      wire({ ...envelopes[3], event: { ...events[3], decision: "maybe" } }),
    ]),
  ).toEqual({ status: "rejected", reason: "invalid-event" });
  expect(
    replayEventProjection(wire(initial), [
      ...frames.slice(0, 7),
      wire({
        ...envelopes[7],
        event: {
          kind: "submission.started",
          clientId: "client-1",
          submissionId: "second",
          execution: { ...execution, runId: "run-b" },
        },
      }),
    ]),
  ).toEqual({ status: "conflict", reason: "lifecycle-conflict" });
  expect(
    replayEventProjection(
      wire({
        ...snapshot,
        state: {
          ...snapshot.state,
          waitingApprovals: [
            { approvalId: "approval-a", clientId: "client-1", submissionId: "first", execution },
          ],
        },
      }),
      [],
    ),
  ).toEqual({ status: "rejected", reason: "invalid-snapshot" });
});

it("contradictory runtime snapshot is rejected", () => {
  const receipt = {
    kind: "event",
    version: { major: 1, minor: 0 },
    identity: { runtimeId: "runtime", historyId: "history", sessionId: "session" },
    cursor: "1",
    event: { kind: "runtime.quiescence", state: "active" },
  };
  const snapshot = {
    kind: "snapshot",
    version: receipt.version,
    identity: receipt.identity,
    cursor: "1",
    state: { submissions: [], completedStreams: [], waitingApprovals: [], runtime: "unknown" },
    recent: [receipt],
  };
  expect(replayEventProjection(encoder.encode(`${JSON.stringify(snapshot)}\n`), [])).toEqual({
    status: "rejected",
    reason: "invalid-snapshot",
  });
  snapshot.state.runtime = "active";
  expect(replayEventProjection(encoder.encode(`${JSON.stringify(snapshot)}\n`), []).status).toBe(
    "applied",
  );
});

it("two client instances with equal sequence ids project distinct submissions", () => {
  const initial = JSON.parse(new TextDecoder().decode(snapshotFrame)) as EventProjectionSnapshot;
  const execution = {
    profileId: "profile",
    runId: "run-a",
    generation: "generation",
    configRevision: "revision",
  };
  const events: LifecycleEvent[] = [
    {
      kind: "submission.accepted",
      clientId: "a",
      submissionId: "1",
      disposition: "queued",
      execution,
    },
    {
      kind: "submission.accepted",
      clientId: "b",
      submissionId: "1",
      disposition: "queued",
      execution: { ...execution, runId: "run-b" },
    },
    { kind: "submission.started", clientId: "a", submissionId: "1", execution },
    {
      kind: "approval.waiting",
      clientId: "a",
      submissionId: "1",
      approvalId: "approval",
      execution,
    },
    { kind: "submission.removed", clientId: "b", submissionId: "1" },
    {
      kind: "approval.resolved",
      clientId: "a",
      submissionId: "1",
      approvalId: "approval",
      execution,
      decision: "approved",
    },
    { kind: "submission.terminal", clientId: "a", submissionId: "1", outcome: "completed" },
  ];
  const frames = events.map((event, index) =>
    encoder.encode(
      `${JSON.stringify({
        kind: "event",
        version: initial.version,
        identity: initial.identity,
        cursor: String(BigInt(initial.cursor) + BigInt(index + 1)),
        event,
      })}\n`,
    ),
  );
  const applied = requireApplied(replayEventProjection(snapshotFrame, frames)).projection;
  expect(applied.submissions.map(({ clientId, terminal }) => ({ clientId, terminal }))).toEqual([
    { clientId: "a", terminal: "completed" },
    { clientId: "b", terminal: "cancelled" },
  ]);
  const snapshot = encoder.encode(
    `${JSON.stringify({
      kind: "snapshot",
      version: initial.version,
      identity: initial.identity,
      cursor: applied.cursor,
      state: {
        submissions: applied.submissions,
        completedStreams: applied.completedStreams,
        waitingApprovals: applied.waitingApprovals,
        runtime: applied.runtime,
      },
      recent: applied.recent,
    })}\n`,
  );
  expect(requireApplied(replayEventProjection(snapshot, frames)).duplicates).toBe(frames.length);
  const wrongClient = encoder.encode(
    `${JSON.stringify({
      kind: "event",
      version: initial.version,
      identity: initial.identity,
      cursor: String(BigInt(initial.cursor) + 6n),
      event: { ...events[5], clientId: "b" },
    })}\n`,
  );
  expect(replayEventProjection(snapshotFrame, [...frames.slice(0, 5), wrongClient])).toEqual({
    status: "conflict",
    reason: "lifecycle-conflict",
  });
});

const activityIdentity = { runtimeId: "runtime-1", historyId: "history-1", sessionId: "session-1" };
const activityBase = { clientId: "client-1", submissionId: "s-1", callId: "call-1" };
const activityFrame = (cursor: number, event: object): Uint8Array =>
  encoder.encode(
    `${JSON.stringify({ kind: "event", version: { major: 1, minor: 0 }, identity: activityIdentity, cursor: String(cursor), event })}\n`,
  );
const zeroSnapshot = encoder.encode(
  `${JSON.stringify({ kind: "snapshot", version: { major: 1, minor: 0 }, identity: activityIdentity, cursor: "0", state: { submissions: [], completedStreams: [], waitingApprovals: [], runtime: "unknown" }, recent: [] })}\n`,
);

it("accepts run activity events without changing the lifecycle projection", () => {
  const events = [
    {
      kind: "todo.updated",
      phases: [{ name: "P", items: [{ content: "a", status: "in_progress" }] }],
    },
    { kind: "run.intent", ...activityBase, text: "Read note.txt", source: "derived" },
    {
      kind: "tool.started",
      ...activityBase,
      tool: "command",
      startedAt: 1_700_000_000_000,
      timeoutMs: null,
    },
    { kind: "tool.elapsed", ...activityBase, elapsedMs: 2000 },
    { kind: "tool.finished", ...activityBase, elapsedMs: 2500, outcome: "completed" },
  ];
  const result = replayEventProjection(
    zeroSnapshot,
    events.map((event, index) => activityFrame(index + 1, event)),
  );
  expect(result).toMatchObject({
    status: "applied",
    projection: { cursor: "5", submissions: [], runtime: "unknown" },
  });
});

it("accepts the job events of a job a package runs itself, which belong to no model call", () => {
  const job = {
    kind: "job.updated",
    clientId: "plugin:task-runner",
    submissionId: "0b7a2c80-7f9e-4d7e-9a45-1d2f6f1c0a11",
    callId: "plugin-0b7a2c80-7f9e-4d7e-9a45-1d2f6f1c0a11",
    jobId: "job-1",
    label: "ok (make ok)",
    status: "running",
    startedAt: 1_700_000_000_000,
    endedAt: null,
    exitCode: null,
    signal: null,
    outputBytes: 0,
    tail: "",
  };
  const done = {
    ...job,
    status: "exited",
    endedAt: 1_700_000_001_000,
    exitCode: 0,
    outputBytes: 9,
    tail: "built ok\n",
  };
  expect(
    replayEventProjection(zeroSnapshot, [activityFrame(1, job), activityFrame(2, done)]),
  ).toMatchObject({ status: "applied", projection: { cursor: "2", submissions: [] } });
});

it.each([
  [
    "unknown todo status",
    { kind: "todo.updated", phases: [{ name: "P", items: [{ content: "a", status: "blocked" }] }] },
  ],
  ["extra key", { kind: "tool.elapsed", ...activityBase, elapsedMs: 1, extra: true }],
  ["negative elapsed", { kind: "tool.elapsed", ...activityBase, elapsedMs: -1 }],
  ["unknown outcome", { kind: "tool.finished", ...activityBase, elapsedMs: 1, outcome: "lost" }],
  [
    "missing call id",
    { kind: "run.intent", clientId: "client-1", submissionId: "s-1", text: "x", source: "model" },
  ],
  ["unknown intent source", { kind: "run.intent", ...activityBase, text: "x", source: "guess" }],
])("rejects malformed activity: %s", (_name, event) => {
  expect(replayEventProjection(zeroSnapshot, [activityFrame(1, event)])).toEqual({
    status: "rejected",
    reason: "invalid-event",
  });
});

it("validates a todo list carried outside an event frame with the same rules as the event", () => {
  const phases = [{ name: "P", items: [{ content: "a", status: "pending" }] }];
  expect(parseTodoPhases(phases)).toEqual(phases);
  expect(parseTodoPhases([{ name: "P", items: [{ content: "a", status: "blocked" }] }])).toBe(
    undefined,
  );
  expect(parseTodoPhases("P")).toBe(undefined);
});
