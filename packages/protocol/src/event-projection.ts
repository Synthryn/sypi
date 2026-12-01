import { parseControlFrame, type ControlValue } from "./session-contract.ts";
import type { ExecutionIdentity } from "./handshake-contract.ts";
import {
  PROTOCOL_MAJOR,
  MAX_PROJECTION_ENTRIES,
  type LifecycleEvent,
  type EventEnvelope,
  type ProjectedSubmission,
  type ProjectedApproval,
  type EventProjectionState,
  type ReplayResult,
  type Receipt,
  type ParsedSnapshot,
  type MutableState,
} from "./event-contract.ts";
import {
  arrayValues,
  asObject,
  exactKeys,
  text,
  oneOf,
  decimalCursor,
  version,
  historyIdentity,
  executionIdentity,
  sameIdentity,
  identityMismatch,
  sameExecution,
  sameOptionalExecution,
  executionKey,
  submissionKey,
  isActivity,
  eventEnvelope,
} from "./event-decode.ts";

/** Snapshot parsing and deterministic replay of lifecycle events into a projection. */
const MAX_REPLAY_EVENTS = 128;
const MAX_EVENT_RECEIPTS = 64;
const MAX_REPLAY_BYTES = 4 * 1_048_576;

function projectedSubmission(value: ControlValue | undefined): ProjectedSubmission | undefined {
  const fields = asObject(value);
  if (
    !fields ||
    !exactKeys(fields, ["clientId", "submissionId", "disposition", "execution", "terminal"])
  )
    return undefined;
  const submissionId = text(fields["submissionId"]);
  const clientId = text(fields["clientId"]);
  if (!clientId) return undefined;
  const disposition = oneOf(fields["disposition"], [
    "started",
    "queued",
    "handled",
    "suspended",
  ] as const);
  const execution = fields["execution"] === null ? null : executionIdentity(fields["execution"]);
  const terminal =
    fields["terminal"] === null
      ? null
      : oneOf(fields["terminal"], ["completed", "failed", "cancelled"] as const);
  if (!submissionId || !disposition || execution === undefined || terminal === undefined)
    return undefined;
  if ((disposition === "handled") !== (execution === null)) return undefined;
  return { clientId, submissionId, disposition, execution, terminal };
}

function projectionState(value: ControlValue | undefined): EventProjectionState | undefined {
  const fields = asObject(value);
  if (
    !fields ||
    !exactKeys(fields, ["submissions", "completedStreams", "waitingApprovals", "runtime"])
  )
    return undefined;
  const rawSubmissions = fields["submissions"];
  const rawStreams = fields["completedStreams"];
  const rawApprovals = fields["waitingApprovals"];
  const submissionValues = arrayValues(rawSubmissions);
  const streamValues = arrayValues(rawStreams);
  const approvalValues = arrayValues(rawApprovals);
  if (!submissionValues || !streamValues || !approvalValues) return undefined;
  if (
    [submissionValues.length, streamValues.length, approvalValues.length].some(
      (count) => count > MAX_PROJECTION_ENTRIES,
    )
  )
    return undefined;

  const submissionList: ProjectedSubmission[] = [];
  for (const raw of submissionValues) {
    const item = projectedSubmission(raw);
    if (!item) return undefined;
    submissionList.push(item);
  }
  if (new Set(submissionList.map(submissionKey)).size !== submissionList.length) return undefined;

  const streamList: ExecutionIdentity[] = [];
  for (const raw of streamValues) {
    const item = executionIdentity(raw);
    if (!item) return undefined;
    streamList.push(item);
  }
  if (new Set(streamList.map(executionKey)).size !== streamList.length) return undefined;
  // ponytail: projection cross-checks scan at most 128 entries; index if that cap grows.
  if (
    streamList.some(
      (stream) =>
        !submissionList.some((item) => item.execution && sameExecution(item.execution, stream)),
    )
  )
    return undefined;

  const approvalList: ProjectedApproval[] = [];
  for (const rawApproval of approvalValues) {
    const item = asObject(rawApproval);
    if (!item || !exactKeys(item, ["approvalId", "clientId", "submissionId", "execution"]))
      return undefined;
    const approvalId = text(item["approvalId"]);
    const submissionId = text(item["submissionId"]);
    const clientId = text(item["clientId"]);
    if (!clientId) return undefined;
    const execution = executionIdentity(item["execution"]);
    if (!approvalId || !submissionId || !execution) return undefined;
    approvalList.push({ approvalId, clientId, submissionId, execution });
  }
  if (new Set(approvalList.map((item) => item.approvalId)).size !== approvalList.length)
    return undefined;
  if (
    approvalList.some((item) => {
      const submission = submissionList.find(
        (candidate) =>
          candidate.clientId === item.clientId && candidate.submissionId === item.submissionId,
      );
      return !submission?.execution || !sameExecution(submission.execution, item.execution);
    })
  )
    return undefined;

  const runtime = oneOf(fields["runtime"], ["unknown", "active", "quiescent"] as const);
  return runtime
    ? {
        submissions: submissionList,
        completedStreams: streamList,
        waitingApprovals: approvalList,
        runtime,
      }
    : undefined;
}

function canonicalEventIdentity(frame: EventEnvelope): string | undefined {
  // Parsed frames are rebuilt in fixed key order, so transport key order is immaterial.
  return JSON.stringify(frame);
}

function snapshot(value: ControlValue | undefined): ParsedSnapshot | undefined {
  const fields = asObject(value);
  if (!fields || !exactKeys(fields, ["kind", "version", "identity", "cursor", "state", "recent"]))
    return undefined;
  const kind = fields["kind"];
  const frameVersion = version(fields["version"]);
  const identity = historyIdentity(fields["identity"]);
  const cursor = decimalCursor(fields["cursor"]);
  const state = projectionState(fields["state"]);
  const rawRecent = arrayValues(fields["recent"]);
  if (kind !== "snapshot" || !frameVersion || !identity || !cursor || !state || !rawRecent)
    return undefined;
  if (rawRecent.length > MAX_EVENT_RECEIPTS) return undefined;

  const receipts: Receipt[] = [];
  for (const raw of rawRecent) {
    const frame = eventEnvelope(raw);
    const frameIdentity = frame && canonicalEventIdentity(frame);
    if (
      !frame ||
      frameIdentity === undefined ||
      frame.version.major !== frameVersion.major ||
      !sameIdentity(frame.identity, identity)
    )
      return undefined;
    receipts.push({ frame, logicalIdentity: frameIdentity });
  }
  if (receipts.length > 0) {
    for (let index = 1; index < receipts.length; index++) {
      const current = receipts[index];
      const previous = receipts[index - 1];
      if (
        !current ||
        !previous ||
        BigInt(current.frame.cursor) !== BigInt(previous.frame.cursor) + 1n
      )
        return undefined;
    }
    if (receipts.at(-1)?.frame.cursor !== cursor) return undefined;
  }
  if (cursor === "0" && receipts.length > 0) return undefined;
  if (!receiptsMatchState(receipts, state)) return undefined;
  return {
    kind: "snapshot",
    version: frameVersion,
    identity,
    cursor,
    state,
    recent: receipts.map((item) => item.frame),
    receipts,
  };
}

function receiptsMatchState(receipts: readonly Receipt[], state: EventProjectionState): boolean {
  // Walk the retained tail backwards: older queued/waiting receipts describe prior, not final state.
  const prior = mutableState(state);
  let runtimeReceiptSeen = false;
  for (let index = receipts.length - 1; index >= 0; index--) {
    const receipt = receipts[index];
    if (!receipt) return false;
    const event = receipt.frame.event;
    if (isActivity(event)) continue;
    if (event.kind === "runtime.quiescence") {
      if (!runtimeReceiptSeen && prior.runtime !== event.state) return false;
      runtimeReceiptSeen = true;
    } else if (event.kind === "stream.completed") {
      if (!prior.completedStreams.delete(executionKey(event.execution))) return false;
    } else if (event.kind === "approval.waiting") {
      const approval = prior.approvals.get(event.approvalId);
      if (
        !approval ||
        approval.clientId !== event.clientId ||
        approval.submissionId !== event.submissionId ||
        !sameExecution(approval.execution, event.execution)
      )
        return false;
      prior.approvals.delete(event.approvalId);
    } else if (event.kind === "approval.resolved") {
      if (prior.approvals.has(event.approvalId)) return false;
      prior.approvals.set(event.approvalId, {
        approvalId: event.approvalId,
        submissionId: event.submissionId,
        clientId: event.clientId,
        execution: event.execution,
      });
    } else {
      const submission = prior.submissions.get(submissionKey(event));
      if (!submission) return false;
      if (event.kind === "submission.accepted") {
        if (
          submission.disposition !== event.disposition ||
          submission.terminal !== null ||
          !sameOptionalExecution(submission.execution, event.execution)
        )
          return false;
        prior.submissions.delete(submissionKey(event));
      } else if (event.kind === "submission.terminal" || event.kind === "submission.removed") {
        if (
          submission.terminal !==
          (event.kind === "submission.removed" ? "cancelled" : event.outcome)
        )
          return false;
        prior.submissions.set(submissionKey(event), { ...submission, terminal: null });
      } else {
        const expected =
          event.kind === "submission.started"
            ? "started"
            : event.kind === "submission.suspended"
              ? "suspended"
              : "queued";
        if (submission.disposition !== expected || submission.terminal !== null) return false;
        if (
          event.kind === "submission.started" &&
          !sameOptionalExecution(submission.execution, event.execution)
        )
          return false;
        prior.submissions.set(submissionKey(event), {
          ...submission,
          disposition: event.kind === "submission.resumed" ? "suspended" : "queued",
        });
      }
    }
  }
  return receipts.every(({ frame }) => applyEvent(prior, frame.event));
}

function mutableState(state: EventProjectionState): MutableState {
  return {
    submissions: new Map(state.submissions.map((item) => [submissionKey(item), item])),
    completedStreams: new Map(state.completedStreams.map((item) => [executionKey(item), item])),
    approvals: new Map(state.waitingApprovals.map((item) => [item.approvalId, item])),
    runtime: state.runtime,
  };
}

function applyEvent(state: MutableState, event: LifecycleEvent): boolean {
  if (isActivity(event)) return true;
  if (
    event.kind === "submission.started" ||
    event.kind === "submission.removed" ||
    event.kind === "submission.suspended" ||
    event.kind === "submission.resumed"
  ) {
    const prior = state.submissions.get(submissionKey(event));
    if (!prior || prior.terminal !== null) return false;
    if (event.kind === "submission.started") {
      if (
        prior.disposition !== "queued" ||
        !prior.execution ||
        !sameExecution(prior.execution, event.execution)
      )
        return false;
      state.submissions.set(submissionKey(event), { ...prior, disposition: "started" });
    } else if (event.kind === "submission.removed") {
      if (prior.disposition !== "queued" && prior.disposition !== "suspended") return false;
      state.submissions.set(submissionKey(event), { ...prior, terminal: "cancelled" });
    } else if (event.kind === "submission.suspended") {
      if (prior.disposition !== "queued") return false;
      state.submissions.set(submissionKey(event), { ...prior, disposition: "suspended" });
    } else {
      if (prior.disposition !== "suspended") return false;
      state.submissions.set(submissionKey(event), { ...prior, disposition: "queued" });
    }
    return true;
  }
  if (event.kind === "approval.resolved") {
    const prior = state.approvals.get(event.approvalId);
    if (
      !prior ||
      prior.clientId !== event.clientId ||
      prior.submissionId !== event.submissionId ||
      !sameExecution(prior.execution, event.execution)
    )
      return false;
    state.approvals.delete(event.approvalId);
    return true;
  }
  if (event.kind === "submission.accepted") {
    if (
      state.submissions.has(submissionKey(event)) ||
      state.submissions.size >= MAX_PROJECTION_ENTRIES
    )
      return false;
    state.submissions.set(submissionKey(event), {
      submissionId: event.submissionId,
      clientId: event.clientId,
      disposition: event.disposition,
      execution: event.execution,
      terminal: null,
    });
    return true;
  }
  if (event.kind === "submission.terminal") {
    const prior = state.submissions.get(submissionKey(event));
    if (!prior || prior.terminal !== null) return false;
    state.submissions.set(submissionKey(event), { ...prior, terminal: event.outcome });
    return true;
  }
  if (event.kind === "stream.completed") {
    const key = executionKey(event.execution);
    // ponytail: each stream checks at most 128 submissions; index by execution if that cap grows.
    if (
      state.completedStreams.has(key) ||
      ![...state.submissions.values()].some(
        (item) => item.execution && sameExecution(item.execution, event.execution),
      )
    )
      return false;
    if (state.completedStreams.size >= MAX_PROJECTION_ENTRIES) return false;
    state.completedStreams.set(key, event.execution);
    return true;
  }
  if (event.kind === "approval.waiting") {
    const submission = state.submissions.get(submissionKey(event));
    if (
      state.approvals.has(event.approvalId) ||
      state.approvals.size >= MAX_PROJECTION_ENTRIES ||
      !submission?.execution ||
      submission.terminal !== null ||
      !sameExecution(submission.execution, event.execution)
    )
      return false;
    state.approvals.set(event.approvalId, {
      approvalId: event.approvalId,
      submissionId: event.submissionId,
      clientId: event.clientId,
      execution: event.execution,
    });
    return true;
  }
  state.runtime = event.state;
  return true;
}

function repair(
  reason: Extract<ReplayResult, { status: "repair-required" }>["reason"],
): ReplayResult {
  return { status: "repair-required", reason };
}

/** Reconstruct a bounded view from a snapshot and raw event frames; never submits or resumes work. */
export function replayEventProjection(
  snapshotFrame: Uint8Array,
  eventFrames: readonly Uint8Array[],
): ReplayResult {
  if (eventFrames.length > MAX_REPLAY_EVENTS)
    return { status: "rejected", reason: "limit-exceeded" };
  let byteCount = snapshotFrame.byteLength;
  for (const frame of eventFrames) {
    byteCount += frame.byteLength;
    if (byteCount > MAX_REPLAY_BYTES) return { status: "rejected", reason: "limit-exceeded" };
  }

  let parsedSnapshot: ControlValue;
  try {
    parsedSnapshot = parseControlFrame(snapshotFrame).value;
  } catch {
    return { status: "rejected", reason: "invalid-frame" };
  }
  const snapshotFields = asObject(parsedSnapshot);
  const snapshotVersion = snapshotFields && version(snapshotFields["version"]);
  if (!snapshotVersion) return { status: "rejected", reason: "invalid-snapshot" };
  if (snapshotVersion.major !== PROTOCOL_MAJOR) return repair("unsupported-major");
  const initial = snapshot(parsedSnapshot);
  if (!initial) return { status: "rejected", reason: "invalid-snapshot" };

  const state = mutableState(initial.state);
  const receipts = [...initial.receipts];
  const seen = new Map(receipts.map((item) => [item.frame.cursor, item.logicalIdentity]));
  let highWater = initial.cursor;
  let duplicates = 0;

  for (const frameBytes of eventFrames) {
    let parsed: ReturnType<typeof parseControlFrame>;
    try {
      parsed = parseControlFrame(frameBytes);
    } catch {
      return { status: "rejected", reason: "invalid-frame" };
    }
    const fields = asObject(parsed.value);
    const frameVersion = fields && version(fields["version"]);
    if (!frameVersion) return { status: "rejected", reason: "invalid-event" };
    if (frameVersion.major !== PROTOCOL_MAJOR || frameVersion.major !== initial.version.major)
      return repair("unsupported-major");
    const event = eventEnvelope(parsed.value);
    if (!event) return { status: "rejected", reason: "invalid-event" };
    const eventIdentity = canonicalEventIdentity(event);
    if (eventIdentity === undefined) return { status: "rejected", reason: "invalid-event" };
    const mismatch = identityMismatch(initial.identity, event.identity);
    if (mismatch) return repair(mismatch);

    const eventCursor = BigInt(event.cursor);
    const highWaterValue = BigInt(highWater);
    if (eventCursor <= highWaterValue) {
      const prior = seen.get(event.cursor);
      if (prior === undefined) return repair("stale-cursor");
      if (prior !== eventIdentity) return { status: "conflict", reason: "cursor-payload-mismatch" };
      duplicates++;
      continue;
    }
    const expected = highWaterValue + 1n;
    if (eventCursor !== expected) return repair("cursor-gap");
    if (
      event.event.kind === "submission.accepted" &&
      state.submissions.size >= MAX_PROJECTION_ENTRIES
    ) {
      let compacted = false;
      for (const [key, submission] of state.submissions) {
        if (
          submission.terminal !== null &&
          (submission.disposition !== "started" ||
            (submission.execution &&
              state.completedStreams.has(executionKey(submission.execution))))
        ) {
          state.submissions.delete(key);
          if (submission.execution)
            state.completedStreams.delete(executionKey(submission.execution));
          compacted = true;
        }
      }
      if (compacted) {
        // Expired projection entries also expire their observational replay receipts.
        receipts.splice(0);
        seen.clear();
      }
    }
    if (!applyEvent(state, event.event))
      return { status: "conflict", reason: "lifecycle-conflict" };

    highWater = event.cursor;
    receipts.push({ frame: event, logicalIdentity: eventIdentity });
    seen.set(event.cursor, eventIdentity);
    if (receipts.length > MAX_EVENT_RECEIPTS) {
      const expired = receipts.shift();
      if (expired) seen.delete(expired.frame.cursor);
    }
  }

  return {
    status: "applied",
    duplicates,
    projection: {
      version: initial.version,
      identity: initial.identity,
      cursor: highWater,
      submissions: [...state.submissions.values()],
      completedStreams: [...state.completedStreams.values()],
      waitingApprovals: [...state.approvals.values()],
      runtime: state.runtime,
      recent: receipts.map((item) => item.frame),
    },
  };
}
