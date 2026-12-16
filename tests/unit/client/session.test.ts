import { expect, it } from "vitest";
import { replayEventProjection } from "../../../packages/protocol/src/event-projection.ts";
import { createClientSession } from "../../../packages/client/src/session.ts";

const encoder = new TextEncoder();

function wireFrame(value: unknown): Uint8Array {
  return encoder.encode(`${JSON.stringify(value)}\n`);
}

function snapshotFrame(historyId = "history-1", cursor = "0") {
  return wireFrame({
    kind: "snapshot",
    version: { major: 1, minor: 0 },
    identity: { runtimeId: "runtime-1", historyId, sessionId: "session-1" },
    cursor,
    state: { submissions: [], completedStreams: [], waitingApprovals: [], runtime: "unknown" },
    recent: [],
  });
}

function eventFrame(cursor: string, event: unknown, historyId = "history-1"): Uint8Array {
  return wireFrame({
    kind: "event",
    version: { major: 1, minor: 0 },
    identity: { runtimeId: "runtime-1", historyId, sessionId: "session-1" },
    cursor,
    event,
  });
}

function runtimeSnapshot(frame: Uint8Array, label: string, content: string) {
  const result = replayEventProjection(frame, []);
  if (result.status !== "applied") throw new Error("test snapshot must be valid");
  return {
    connection: "connected" as const,
    profile: { id: "profile-1", label },
    session: { id: "profile-1", homeProfileId: "profile-1" },
    projection: result.projection,
    transcript: [
      {
        id: "message-1",
        kind: "assistant" as const,
        status: "completed" as const,
        title: "assistant",
        content,
      },
    ],
  };
}

it("client projection preserves state across connection changes and rejects discontinuous history", () => {
  const accepted = eventFrame("1", {
    kind: "submission.accepted",
    clientId: "client-1",
    submissionId: "submission-1",
    disposition: "started",
    execution: {
      profileId: "profile-1",
      runId: "run-1",
      generation: "generation-1",
      configRevision: "revision-1",
    },
  });
  const active = eventFrame("2", { kind: "runtime.quiescence", state: "active" });
  const resyncs: string[] = [];
  const updates: unknown[] = [];

  const session = createClientSession(
    (snapshot) => updates.push(snapshot),
    (reason) => resyncs.push(reason),
  );
  const base = snapshotFrame();
  session.setConnection("connected");
  expect(session.replaceSnapshot(base, runtimeSnapshot(base, "Work", "Original answer"))).toEqual({
    status: "applied",
    duplicates: 0,
  });
  expect(session.receiveEventFrames([accepted, active])).toEqual({
    status: "applied",
    duplicates: 0,
  });

  const known = session.snapshot;
  expect(known?.projection).toMatchObject({
    cursor: "2",
    runtime: "active",
    submissions: [{ submissionId: "submission-1" }],
  });
  const updateCount = updates.length;
  session.setConnection("disconnected");
  expect(session.snapshot).toEqual({ ...known, connection: "disconnected" });
  session.setConnection("connected");
  expect(updates).toHaveLength(updateCount + 2);
  expect(session.snapshot).toEqual({ ...known, connection: "connected" });

  const duplicateCount = updates.length;
  expect(session.receiveEventFrames([active])).toEqual({ status: "applied", duplicates: 1 });
  expect(updates).toHaveLength(duplicateCount);

  const current = session.snapshot;
  if (!current) throw new Error("accepted snapshot must be available");
  const nextRuntime = {
    ...current,
    profile: { id: "profile-1", label: "Renamed" },
    session: { id: "profile-1", homeProfileId: "profile-1" },
    transcript: [
      {
        id: "message-2",
        kind: "assistant" as const,
        status: "completed" as const,
        title: "assistant",
        content: "Updated answer",
      },
    ],
  };
  expect(session.updateRuntimeSnapshot(nextRuntime)).toEqual({ status: "applied", duplicates: 0 });
  expect(session.snapshot?.profile.label).toBe("Renamed");
  expect(session.snapshot?.transcript[0]?.content).toBe("Updated answer");

  const beforeInvalid = session.snapshot;
  const publicationsBeforeInvalid = [...updates];
  const wrongHistory = {
    ...nextRuntime,
    profile: { id: "profile-2", label: "Other history" },
    session: { id: "profile-2", homeProfileId: "profile-2" },
    projection: {
      ...nextRuntime.projection,
      identity: { ...nextRuntime.projection.identity, historyId: "history-2" },
    },
  };
  expect(session.updateRuntimeSnapshot(wrongHistory)).toEqual({
    status: "resync-required",
    reason: "snapshot-identity-mismatch",
  });
  expect(session.receiveEventFrames([encoder.encode("{not-json\n")])).toEqual({
    status: "resync-required",
    reason: "invalid-frame",
  });
  expect(
    session.receiveEventFrames([
      eventFrame("3", { kind: "runtime.quiescence", state: "quiescent" }, "history-2"),
    ]),
  ).toEqual({ status: "resync-required", reason: "history-mismatch" });
  expect(
    session.receiveEventFrames([
      eventFrame("4", { kind: "runtime.quiescence", state: "quiescent" }),
    ]),
  ).toEqual({ status: "resync-required", reason: "cursor-gap" });
  expect(session.replaceSnapshot(encoder.encode("{not-json\n"), nextRuntime)).toEqual({
    status: "resync-required",
    reason: "invalid-frame",
  });
  expect(session.snapshot).toEqual(beforeInvalid);
  expect(updates).toEqual(publicationsBeforeInvalid);
  expect(session.snapshot?.profile.label).toBe("Renamed");
  expect(session.snapshot?.projection.cursor).toBe("2");

  const replacement = snapshotFrame("history-2");
  const replacementRuntime = {
    ...runtimeSnapshot(replacement, "Research", "Replacement history"),
    connection: "disconnected" as const,
  };
  expect(session.replaceSnapshot(replacement, replacementRuntime)).toEqual({
    status: "applied",
    duplicates: 0,
  });
  expect(session.snapshot?.connection).toBe("connected");
  expect(session.snapshot?.projection.identity.historyId).toBe("history-2");
  expect(session.snapshot?.projection.submissions).toEqual([]);
  expect(session.snapshot?.profile.label).toBe("Research");
  expect(session.snapshot?.transcript[0]?.content).toBe("Replacement history");
  expect(resyncs).toEqual([
    "snapshot-identity-mismatch",
    "invalid-frame",
    "history-mismatch",
    "cursor-gap",
    "invalid-frame",
  ]);
});

it("client projection folds todos, intent and tool timing from activity events", () => {
  const seen: unknown[] = [];
  const session = createClientSession(
    () => undefined,
    () => undefined,
    (activity) => seen.push(activity),
  );
  const base = snapshotFrame();
  session.replaceSnapshot(base, runtimeSnapshot(base, "Work", "answer"));
  const ids = { clientId: "client-1", submissionId: "s-1", callId: "call-1" };
  const frames = [
    eventFrame("1", {
      kind: "todo.updated",
      phases: [{ name: "P", items: [{ content: "a", status: "in_progress" }] }],
    }),
    eventFrame("2", { kind: "run.intent", ...ids, text: "Run tests", source: "model" }),
    eventFrame("3", {
      kind: "tool.started",
      ...ids,
      tool: "command",
      startedAt: 5,
      timeoutMs: 30000,
    }),
    eventFrame("4", { kind: "tool.elapsed", ...ids, elapsedMs: 2000 }),
  ];
  expect(session.receiveEventFrames(frames).status).toBe("applied");
  expect(session.activity).toEqual({
    todos: [{ name: "P", items: [{ content: "a", status: "in_progress" }] }],
    intent: { callId: "call-1", text: "Run tests" },
    tools: [
      {
        callId: "call-1",
        tool: "command",
        startedAt: 5,
        timeoutMs: 30000,
        elapsedMs: 2000,
        outcome: null,
      },
    ],
    asks: [],
    jobs: [],
  });
  // Re-delivered frames are not folded twice.
  const count = seen.length;
  session.receiveEventFrames(frames);
  expect(seen).toHaveLength(count);
  session.receiveEventFrames([
    eventFrame("5", { kind: "tool.finished", ...ids, elapsedMs: 2600, outcome: "completed" }),
  ]);
  expect(session.activity.tools[0]).toMatchObject({ elapsedMs: 2600, outcome: "completed" });
});

it("client projection keeps each background job at its latest state", () => {
  const session = createClientSession(
    () => undefined,
    () => undefined,
  );
  const base = snapshotFrame();
  session.replaceSnapshot(base, runtimeSnapshot(base, "Work", "answer"));
  const job = {
    kind: "job.updated",
    clientId: "client-1",
    submissionId: "s-1",
    callId: "call-1",
    jobId: "job-1",
    label: "pnpm test",
    startedAt: 5,
    endedAt: null,
    exitCode: null,
    signal: null,
    outputBytes: 0,
    tail: "",
  } as const;
  expect(
    session.receiveEventFrames([
      eventFrame("1", { ...job, status: "running" }),
      eventFrame("2", { ...job, status: "running", outputBytes: 12, tail: "all green\n" }),
      eventFrame("3", { ...job, jobId: "job-2", label: "pnpm lint", status: "running" }),
    ]).status,
  ).toBe("applied");
  expect(session.activity.jobs.map((entry) => [entry.jobId, entry.outputBytes])).toEqual([
    ["job-1", 12],
    ["job-2", 0],
  ]);
  session.receiveEventFrames([
    eventFrame("4", { ...job, status: "exited", endedAt: 9, exitCode: 1, outputBytes: 20 }),
  ]);
  expect(session.activity.jobs[0]).toMatchObject({
    jobId: "job-1",
    status: "exited",
    exitCode: 1,
    endedAt: 9,
  });
  // A malformed job event (an exit code that is not an integer) never reaches the view.
  const before = session.activity;
  session.receiveEventFrames([eventFrame("5", { ...job, status: "exited", exitCode: 1.5 })]);
  expect(session.activity).toBe(before);
});

it("client projection keeps a question until it is resolved", () => {
  const session = createClientSession(
    () => undefined,
    () => undefined,
  );
  const base = snapshotFrame();
  session.replaceSnapshot(base, runtimeSnapshot(base, "Work", "answer"));
  const ids = { clientId: "client-1", submissionId: "s-1", callId: "call-1", askId: "ask-1" };
  session.receiveEventFrames([
    eventFrame("1", {
      kind: "ask.requested",
      ...ids,
      mode: "multiple",
      question: "Which checks?",
      options: [
        { label: "unit", description: "fast" },
        { label: "e2e", description: null },
      ],
      recommended: ["unit"],
      deadline: 1_000,
      timeoutAnswersNothing: true,
    }),
  ]);
  expect(session.activity.asks).toEqual([
    {
      askId: "ask-1",
      callId: "call-1",
      mode: "multiple",
      question: "Which checks?",
      options: [
        { label: "unit", description: "fast" },
        { label: "e2e", description: null },
      ],
      recommended: ["unit"],
      deadline: 1_000,
      timeoutAnswersNothing: true,
    },
  ]);
  session.receiveEventFrames([
    eventFrame("2", { kind: "ask.resolved", ...ids, outcome: "skipped" }),
  ]);
  expect(session.activity.asks).toEqual([]);
  // A malformed question (an unknown mode) is refused, not folded.
  const refused = session.receiveEventFrames([
    eventFrame("3", {
      kind: "ask.requested",
      ...ids,
      askId: "ask-2",
      mode: "dial",
      question: "?",
      options: [],
      recommended: [],
      deadline: null,
    }),
  ]);
  expect(refused.status).not.toBe("applied");
  expect(session.activity.asks).toEqual([]);
});

it("a question asked right after a run settles survives the readback that began before it", () => {
  const session = createClientSession(
    () => undefined,
    () => undefined,
  );
  const base = snapshotFrame();
  const ids = { clientId: "dialog:notes", submissionId: "s-1", callId: "dialog-1" };
  const ask = (askId: string) => ({
    kind: "ask.requested",
    ...ids,
    askId,
    mode: "single",
    question: "Where?",
    options: [{ label: "a", description: null }],
    recommended: [],
    deadline: null,
  });
  session.replaceSnapshot(base, runtimeSnapshot(base, "Work", "answer"));
  // The question's frame lands before the readback (built without it) is applied.
  session.receiveEventFrames([eventFrame("1", ask("ask-1"))]);
  session.replaceSnapshot(base, runtimeSnapshot(base, "Work", "answer"));
  expect(session.activity.asks.map(({ askId }) => askId)).toEqual(["ask-1"]);
  // Control: a question answered by a later frame is not brought back by a readback that still lists it.
  const fresh = createClientSession(
    () => undefined,
    () => undefined,
  );
  fresh.replaceSnapshot(base, runtimeSnapshot(base, "Work", "answer"));
  fresh.receiveEventFrames([
    eventFrame("1", ask("ask-2")),
    eventFrame("2", { kind: "ask.resolved", ...ids, askId: "ask-2", outcome: "answered" }),
  ]);
  const { kind: _kind, ...listed } = ask("ask-2");
  fresh.replaceSnapshot(base, {
    ...runtimeSnapshot(base, "Work", "answer"),
    asks: [listed],
  } as never);
  expect(fresh.activity.asks).toEqual([]);
});

it("a job's ending that a snapshot passed still reaches the activity, and a stale readback cannot undo it", () => {
  const session = createClientSession(
    () => undefined,
    () => undefined,
  );
  const job = {
    jobId: "job-1",
    callId: "call-1",
    label: "tail",
    status: "running" as const,
    startedAt: 1,
    endedAt: null,
    exitCode: null,
    signal: null,
    outputBytes: 0,
    tail: "",
  };
  const ended = { ...job, status: "cancelled" as const, endedAt: 9 };
  const base = snapshotFrame();
  session.replaceSnapshot(base, { ...runtimeSnapshot(base, "Work", "answer"), jobs: [job] });
  expect(session.activity.jobs).toEqual([job]);

  // The ending's frame is covered by this snapshot, so it is never folded: the snapshot carries it.
  const later = snapshotFrame("history-1", "5");
  session.replaceSnapshot(later, { ...runtimeSnapshot(later, "Work", "answer"), jobs: [ended] });
  expect(session.activity.jobs).toEqual([ended]);

  // A readback taken before the ending cannot bring the job back to life.
  session.replaceSnapshot(base, { ...runtimeSnapshot(base, "Work", "answer"), jobs: [job] });
  expect(session.activity.jobs).toEqual([ended]);
});

it("a client that attaches mid-run starts from the snapshot's todos and later events replace them", () => {
  const seen: unknown[] = [];
  const session = createClientSession(
    () => undefined,
    () => undefined,
    (activity) => seen.push(activity),
  );
  const base = snapshotFrame();
  const todos = [{ name: "P", items: [{ content: "a", status: "in_progress" as const }] }];
  session.replaceSnapshot(base, { ...runtimeSnapshot(base, "Work", "answer"), todos });
  expect(session.activity.todos).toEqual(todos);
  expect(session.snapshot?.todos).toEqual(todos);

  const replaced = [{ name: "P", items: [{ content: "a", status: "done" }] }];
  session.receiveEventFrames([eventFrame("1", { kind: "todo.updated", phases: replaced })]);
  expect(session.activity.todos).toEqual(replaced);

  // A readback built before that event keeps the newer list.
  session.replaceSnapshot(base, runtimeSnapshot(base, "Work", "answer"));
  expect(session.activity.todos).toEqual(replaced);
  // A later snapshot of a list the runtime has since emptied clears the stale one.
  const later = snapshotFrame("history-1", "2");
  session.replaceSnapshot(later, runtimeSnapshot(later, "Work", "answer"));
  expect(session.activity.todos).toEqual([]);
  expect(seen).toHaveLength(4);
});

it("a client that attaches while a question waits shows it and drops it when it resolves", () => {
  const session = createClientSession(
    () => undefined,
    () => undefined,
  );
  const base = snapshotFrame();
  const ask = {
    askId: "ask-1",
    callId: "call-1",
    mode: "single" as const,
    question: "Which?",
    options: [{ label: "a", description: null }],
    recommended: ["a"],
    deadline: null,
  };
  session.replaceSnapshot(base, { ...runtimeSnapshot(base, "Work", "answer"), asks: [ask] });
  expect(session.activity.asks).toEqual([ask]);
  const ids = { clientId: "client-1", submissionId: "s-1", callId: "call-1", askId: "ask-1" };
  session.receiveEventFrames([
    eventFrame("1", { kind: "ask.resolved", ...ids, outcome: "answered" }),
  ]);
  expect(session.activity.asks).toEqual([]);
  // A re-snapshot after the answer shows none.
  session.replaceSnapshot(base, runtimeSnapshot(base, "Work", "answer"));
  expect(session.activity.asks).toEqual([]);
});

it("switching to another session drops the first session's open question and todos", () => {
  const session = createClientSession(
    () => undefined,
    () => undefined,
  );
  const a = snapshotFrame("history-a", "5");
  session.replaceSnapshot(a, runtimeSnapshot(a, "Work", "answer"));
  session.receiveEventFrames([
    eventFrame(
      "6",
      {
        kind: "ask.requested",
        clientId: "dialog:notes",
        submissionId: "s-1",
        callId: "dialog-1",
        askId: "ask-a",
        mode: "single",
        question: "Where?",
        options: [{ label: "a", description: null }],
        recommended: [],
        deadline: null,
      },
      "history-a",
    ),
    eventFrame("7", { kind: "todo.updated", phases: [{ name: "A", items: [] }] }, "history-a"),
  ]);
  expect(session.activity.asks.map(({ askId }) => askId)).toEqual(["ask-a"]);
  // B's journal is behind A's cursor.
  const b = snapshotFrame("history-b", "1");
  session.replaceSnapshot(b, runtimeSnapshot(b, "Work", "answer"));
  expect(session.activity.asks).toEqual([]);
  expect(session.activity.todos).toEqual([]);
});

it("jobs a snapshot brings are announced while that snapshot is the session's, not the one left", () => {
  const seen: (string | undefined)[] = [];
  const session: ReturnType<typeof createClientSession> = createClientSession(
    () => undefined,
    () => undefined,
    () => seen.push(session.snapshot?.projection.identity.historyId),
  );
  const a = snapshotFrame("history-a", "5");
  session.replaceSnapshot(a, runtimeSnapshot(a, "Work", "answer"));
  const job = {
    jobId: "job-1",
    callId: "call-1",
    label: "watch",
    status: "running" as const,
    startedAt: 1,
    endedAt: null,
    exitCode: null,
    signal: null,
    outputBytes: 0,
    tail: "",
  };
  const b = snapshotFrame("history-b", "1");
  session.replaceSnapshot(b, { ...runtimeSnapshot(b, "Work", "answer"), jobs: [job] });
  expect(seen).toEqual(["history-b"]);
});

it("a read begun before newer events does not drop them", () => {
  const resyncs: string[] = [];
  const session = createClientSession(
    () => undefined,
    (reason) => resyncs.push(reason),
  );
  const base = snapshotFrame();
  session.replaceSnapshot(base, runtimeSnapshot(base, "Work", "answer"));
  const ids = { clientId: "client-1", submissionId: "s-1", callId: "call-1" };
  const started = eventFrame("1", {
    kind: "tool.started",
    ...ids,
    tool: "command",
    startedAt: 5,
    timeoutMs: 30000,
  });
  session.receiveEventFrames([started]);
  // The read was taken before cursor 1 and lands after it was delivered.
  session.replaceSnapshot(base, runtimeSnapshot(base, "Work", "answer"));
  const finished = eventFrame("2", {
    kind: "tool.finished",
    ...ids,
    elapsedMs: 9,
    outcome: "completed",
  });
  expect(session.receiveEventFrames([finished]).status).toBe("applied");
  expect(session.snapshot?.projection.cursor).toBe("2");
  expect(resyncs).toEqual([]);
});
