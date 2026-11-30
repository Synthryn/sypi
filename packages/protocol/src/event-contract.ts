/** Local replay projection contract; it does not grant authority or durability. */
import { parseControlFrame, type ControlObject, type ControlValue } from "./session-contract.ts";
import type { ExecutionIdentity } from "./handshake-contract.ts";

const PROTOCOL_MAJOR = 1;
const MAX_CURSOR_DIGITS = 128;
const MAX_IDENTIFIER_LENGTH = 256;
export const MAX_PROJECTION_ENTRIES = 128;
const MAX_REPLAY_EVENTS = 128;
const MAX_EVENT_RECEIPTS = 64;
const MAX_REPLAY_BYTES = 4 * 1_048_576;
export const MAX_ACTIVITY_TEXT = 1024;
const MAX_TODO_PHASES = 64;
const MAX_TODO_ITEMS = 256;

export interface EventHistoryIdentity {
  readonly runtimeId: string;
  readonly historyId: string;
  readonly sessionId: string;
}

interface EventProtocolVersion {
  readonly major: number;
  readonly minor: number;
}

type SubmissionDisposition = "started" | "queued" | "handled" | "suspended";
export type SubmissionTerminal = "completed" | "failed" | "cancelled";

export type TodoStatus = "pending" | "in_progress" | "done" | "dropped";
export interface TodoItem {
  readonly content: string;
  readonly status: TodoStatus;
}
export interface TodoPhase {
  readonly name: string;
  readonly items: readonly TodoItem[];
}
export type ToolOutcome = "completed" | "failed" | "denied" | "stopped";

export const JOB_STATUSES = ["running", "exited", "failed", "cancelled", "timed_out"] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];

export const ASK_MODES = ["single", "multiple", "text"] as const;
export type AskMode = (typeof ASK_MODES)[number];
const ASK_OUTCOMES = ["answered", "skipped", "timed-out", "cancelled"] as const;
export type AskOutcome = (typeof ASK_OUTCOMES)[number];
export interface AskOption {
  readonly label: string;
  readonly description: string | null;
}
const MAX_ASK_OPTIONS = 16;

/** Observational run activity: it never changes the replay projection, only the cursor. */
export type ActivityEvent =
  | { readonly kind: "todo.updated"; readonly phases: readonly TodoPhase[] }
  | {
      readonly kind: "ask.requested";
      readonly clientId: string;
      readonly submissionId: string;
      readonly callId: string;
      /** Names this question in `client.ask.answer`; unique per question. */
      readonly askId: string;
      readonly mode: AskMode;
      readonly question: string;
      readonly options: readonly AskOption[];
      /** Labels of the options the model recommends; also what a timeout answers. */
      readonly recommended: readonly string[];
      /** Epoch milliseconds when the question answers itself, or null when it waits for ever. */
      readonly deadline: number | null;
      /** Set only when the host itself asks on a package's behalf (never by the model): who asks. */
      readonly origin?: { readonly id: string; readonly origin: string };
    }
  | {
      readonly kind: "ask.resolved";
      readonly clientId: string;
      readonly submissionId: string;
      readonly callId: string;
      readonly askId: string;
      readonly outcome: AskOutcome;
    }
  | {
      /** A background command started, wrote output or ended; each event is the job's whole state. */
      readonly kind: "job.updated";
      readonly clientId: string;
      readonly submissionId: string;
      /** The `command` call that started the job. */
      readonly callId: string;
      readonly jobId: string;
      readonly label: string;
      readonly status: JobStatus;
      readonly startedAt: number;
      readonly endedAt: number | null;
      readonly exitCode: number | null;
      readonly signal: string | null;
      /** Bytes the job wrote in all. */
      readonly outputBytes: number;
      /** The newest output, possibly empty. */
      readonly tail: string;
    }
  | {
      readonly kind: "run.intent";
      readonly clientId: string;
      readonly submissionId: string;
      readonly callId: string;
      readonly text: string;
      readonly source: "model" | "derived";
    }
  | {
      readonly kind: "tool.started";
      readonly clientId: string;
      readonly submissionId: string;
      readonly callId: string;
      readonly tool: string;
      readonly startedAt: number;
      readonly timeoutMs: number | null;
    }
  | {
      readonly kind: "tool.elapsed";
      readonly clientId: string;
      readonly submissionId: string;
      readonly callId: string;
      readonly elapsedMs: number;
    }
  | {
      readonly kind: "tool.finished";
      readonly clientId: string;
      readonly submissionId: string;
      readonly callId: string;
      readonly elapsedMs: number;
      readonly outcome: ToolOutcome;
    };

export type LifecycleEvent =
  | ActivityEvent
  | {
      readonly kind: "submission.accepted";
      readonly submissionId: string;
      readonly clientId: string;
      readonly disposition: SubmissionDisposition;
      readonly execution: ExecutionIdentity | null;
    }
  | {
      readonly kind: "submission.started";
      readonly submissionId: string;
      readonly clientId: string;
      readonly execution: ExecutionIdentity;
    }
  | {
      readonly kind: "submission.removed";
      readonly submissionId: string;
      readonly clientId: string;
    }
  | {
      readonly kind: "submission.suspended";
      readonly submissionId: string;
      readonly clientId: string;
    }
  | {
      readonly kind: "submission.resumed";
      readonly submissionId: string;
      readonly clientId: string;
    }
  | {
      readonly kind: "approval.resolved";
      readonly approvalId: string;
      readonly submissionId: string;
      readonly clientId: string;
      readonly execution: ExecutionIdentity;
      readonly decision: "approved" | "denied" | "cancelled";
    }
  | {
      readonly kind: "submission.terminal";
      readonly submissionId: string;
      readonly clientId: string;
      readonly outcome: SubmissionTerminal;
    }
  | { readonly kind: "stream.completed"; readonly execution: ExecutionIdentity }
  | {
      readonly kind: "approval.waiting";
      readonly approvalId: string;
      readonly submissionId: string;
      readonly clientId: string;
      readonly execution: ExecutionIdentity;
    }
  | { readonly kind: "runtime.quiescence"; readonly state: "active" | "quiescent" };

export interface EventEnvelope {
  readonly kind: "event";
  readonly version: EventProtocolVersion;
  readonly identity: EventHistoryIdentity;
  readonly cursor: string;
  readonly event: LifecycleEvent;
}

interface ProjectedSubmission {
  readonly submissionId: string;
  readonly clientId: string;
  readonly disposition: SubmissionDisposition;
  readonly execution: ExecutionIdentity | null;
  /** Null means no terminal event is present; the field itself is required. */
  readonly terminal: SubmissionTerminal | null;
}

interface ProjectedApproval {
  readonly approvalId: string;
  readonly submissionId: string;
  readonly clientId: string;
  readonly execution: ExecutionIdentity;
}

interface EventProjectionState {
  readonly submissions: readonly ProjectedSubmission[];
  readonly completedStreams: readonly ExecutionIdentity[];
  readonly waitingApprovals: readonly ProjectedApproval[];
  readonly runtime: "unknown" | "active" | "quiescent";
}

export interface EventProjectionSnapshot {
  readonly kind: "snapshot";
  readonly version: EventProtocolVersion;
  readonly identity: EventHistoryIdentity;
  readonly cursor: string;
  readonly state: EventProjectionState;
  /** Bounded cursor receipts let reconnects recognize recent identical frames. */
  readonly recent: readonly EventEnvelope[];
}

export interface EventProjection extends EventProjectionState {
  readonly version: EventProtocolVersion;
  readonly identity: EventHistoryIdentity;
  readonly cursor: string;
  readonly recent: readonly EventEnvelope[];
}

export type ReplayResult =
  | {
      readonly status: "applied";
      readonly projection: EventProjection;
      readonly duplicates: number;
    }
  | {
      readonly status: "repair-required";
      readonly reason:
        | "cursor-gap"
        | "stale-cursor"
        | "runtime-mismatch"
        | "history-mismatch"
        | "session-mismatch"
        | "unsupported-major";
    }
  | {
      readonly status: "conflict";
      readonly reason: "cursor-payload-mismatch" | "lifecycle-conflict";
    }
  | {
      readonly status: "rejected";
      readonly reason: "invalid-frame" | "invalid-snapshot" | "invalid-event" | "limit-exceeded";
    };

interface Receipt {
  readonly frame: EventEnvelope;
  readonly logicalIdentity: string;
}

interface ParsedSnapshot extends EventProjectionSnapshot {
  readonly receipts: readonly Receipt[];
}

interface MutableState {
  readonly submissions: Map<string, ProjectedSubmission>;
  readonly completedStreams: Map<string, ExecutionIdentity>;
  readonly approvals: Map<string, ProjectedApproval>;
  runtime: EventProjectionState["runtime"];
}

function arrayValues(value: ControlValue | undefined): readonly ControlValue[] | undefined {
  return Array.isArray(value) ? value : undefined;
}

function asObject(value: ControlValue | undefined): ControlObject | undefined {
  if (value === undefined || value === null || typeof value !== "object" || Array.isArray(value))
    return undefined;
  // ControlValue has only ControlObject or readonly arrays in its object branch.
  return value as ControlObject;
}

function exactKeys(value: ControlObject, keys: readonly string[]): boolean {
  return (
    Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key))
  );
}

function text(value: ControlValue | undefined): string | undefined {
  return typeof value === "string" &&
    value.trim().length > 0 &&
    value.length <= MAX_IDENTIFIER_LENGTH
    ? value
    : undefined;
}

function oneOf<const T extends readonly string[]>(
  value: ControlValue | undefined,
  values: T,
): T[number] | undefined {
  return typeof value === "string" && values.some((candidate) => candidate === value)
    ? value
    : undefined;
}

function decimalCursor(value: ControlValue | undefined): string | undefined {
  return typeof value === "string" &&
    value.length <= MAX_CURSOR_DIGITS &&
    /^(?:0|[1-9]\d*)$/u.test(value)
    ? value
    : undefined;
}

function version(value: ControlValue | undefined): EventProtocolVersion | undefined {
  const fields = asObject(value);
  if (!fields || !exactKeys(fields, ["major", "minor"])) return undefined;
  const { major, minor } = fields;
  if (
    typeof major !== "number" ||
    !Number.isSafeInteger(major) ||
    major < 0 ||
    typeof minor !== "number" ||
    !Number.isSafeInteger(minor) ||
    minor < 0
  )
    return undefined;
  return { major, minor };
}

function historyIdentity(value: ControlValue | undefined): EventHistoryIdentity | undefined {
  const fields = asObject(value);
  if (!fields || !exactKeys(fields, ["runtimeId", "historyId", "sessionId"])) return undefined;
  const runtimeId = text(fields["runtimeId"]);
  const historyId = text(fields["historyId"]);
  const sessionId = text(fields["sessionId"]);
  return runtimeId && historyId && sessionId ? { runtimeId, historyId, sessionId } : undefined;
}

function executionIdentity(value: ControlValue | undefined): ExecutionIdentity | undefined {
  const fields = asObject(value);
  if (!fields || !exactKeys(fields, ["profileId", "runId", "generation", "configRevision"]))
    return undefined;
  const profileId = text(fields["profileId"]);
  const runId = text(fields["runId"]);
  const generation = text(fields["generation"]);
  const configRevision = text(fields["configRevision"]);
  return profileId && runId && generation && configRevision
    ? { profileId, runId, generation, configRevision }
    : undefined;
}

function sameIdentity(left: EventHistoryIdentity, right: EventHistoryIdentity): boolean {
  return (
    left.runtimeId === right.runtimeId &&
    left.historyId === right.historyId &&
    left.sessionId === right.sessionId
  );
}

function identityMismatch(
  left: EventHistoryIdentity,
  right: EventHistoryIdentity,
): Extract<ReplayResult, { status: "repair-required" }>["reason"] | undefined {
  if (left.runtimeId !== right.runtimeId) return "runtime-mismatch";
  if (left.historyId !== right.historyId) return "history-mismatch";
  if (left.sessionId !== right.sessionId) return "session-mismatch";
  return undefined;
}

function sameExecution(left: ExecutionIdentity, right: ExecutionIdentity): boolean {
  return (
    left.profileId === right.profileId &&
    left.runId === right.runId &&
    left.generation === right.generation &&
    left.configRevision === right.configRevision
  );
}

function sameOptionalExecution(
  left: ExecutionIdentity | null,
  right: ExecutionIdentity | null,
): boolean {
  return left === null ? right === null : right !== null && sameExecution(left, right);
}

function executionKey(value: ExecutionIdentity): string {
  return JSON.stringify([value.profileId, value.runId, value.generation, value.configRevision]);
}

function submissionKey(value: {
  readonly clientId: string;
  readonly submissionId: string;
}): string {
  return JSON.stringify([value.clientId, value.submissionId]);
}

function activityText(value: ControlValue | undefined): string | undefined {
  return typeof value === "string" && value.trim().length > 0 && value.length <= MAX_ACTIVITY_TEXT
    ? value
    : undefined;
}

function millis(value: ControlValue | undefined): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

function todoPhases(value: ControlValue | undefined): readonly TodoPhase[] | undefined {
  const rawPhases = arrayValues(value);
  if (!rawPhases || rawPhases.length > MAX_TODO_PHASES) return undefined;
  const phases: TodoPhase[] = [];
  for (const rawPhase of rawPhases) {
    const phase = asObject(rawPhase);
    if (!phase || !exactKeys(phase, ["name", "items"])) return undefined;
    const name = activityText(phase["name"]);
    const rawItems = arrayValues(phase["items"]);
    if (!name || !rawItems || rawItems.length > MAX_TODO_ITEMS) return undefined;
    const items: TodoItem[] = [];
    for (const rawItem of rawItems) {
      const item = asObject(rawItem);
      if (!item || !exactKeys(item, ["content", "status"])) return undefined;
      const content = activityText(item["content"]);
      const status = oneOf(item["status"], ["pending", "in_progress", "done", "dropped"] as const);
      if (!content || !status) return undefined;
      items.push({ content, status });
    }
    phases.push({ name, items });
  }
  return phases;
}

/** Validates a todo list received outside an event frame, e.g. in a session snapshot. */
export function parseTodoPhases(value: ControlValue | undefined): readonly TodoPhase[] | undefined {
  return todoPhases(value);
}

/** Validates one waiting question received outside an event frame, e.g. in a session snapshot. */
export function parseAskRequest(
  value: ControlValue | undefined,
): Extract<ActivityEvent, { kind: "ask.requested" }> | undefined {
  const fields = asObject(value);
  const event = fields ? activityEvent(fields["kind"], fields) : undefined;
  return event?.kind === "ask.requested" ? event : undefined;
}

function askOptions(value: ControlValue | undefined): readonly AskOption[] | undefined {
  const raw = arrayValues(value);
  if (!raw || raw.length > MAX_ASK_OPTIONS) return undefined;
  const options: AskOption[] = [];
  for (const entry of raw) {
    const option = asObject(entry);
    if (!option || !exactKeys(option, ["label", "description"])) return undefined;
    const label = activityText(option["label"]);
    const description = option["description"] === null ? null : activityText(option["description"]);
    if (!label || description === undefined) return undefined;
    options.push({ label, description });
  }
  return options;
}

function activityEvent(
  kind: ControlValue | undefined,
  fields: ControlObject,
): ActivityEvent | undefined {
  if (kind === "todo.updated") {
    if (!exactKeys(fields, ["kind", "phases"])) return undefined;
    const phases = todoPhases(fields["phases"]);
    return phases ? { kind, phases } : undefined;
  }
  const clientId = text(fields["clientId"]);
  const submissionId = text(fields["submissionId"]);
  const callId = text(fields["callId"]);
  if (!clientId || !submissionId || !callId) return undefined;
  const ids = ["kind", "clientId", "submissionId", "callId"];
  if (kind === "run.intent" && exactKeys(fields, [...ids, "text", "source"])) {
    const intent = activityText(fields["text"]);
    const source = oneOf(fields["source"], ["model", "derived"] as const);
    return intent && source
      ? { kind, clientId, submissionId, callId, text: intent, source }
      : undefined;
  }
  if (kind === "tool.started" && exactKeys(fields, [...ids, "tool", "startedAt", "timeoutMs"])) {
    const tool = text(fields["tool"]);
    const startedAt = millis(fields["startedAt"]);
    const timeoutMs = fields["timeoutMs"] === null ? null : millis(fields["timeoutMs"]);
    return tool && startedAt !== undefined && timeoutMs !== undefined
      ? { kind, clientId, submissionId, callId, tool, startedAt, timeoutMs }
      : undefined;
  }
  if (
    kind === "ask.requested" &&
    exactKeys(fields, [
      ...ids,
      "askId",
      "mode",
      "question",
      "options",
      "recommended",
      "deadline",
      ...("origin" in fields ? ["origin"] : []),
    ])
  ) {
    const askId = text(fields["askId"]);
    const mode = oneOf(fields["mode"], ASK_MODES);
    const question = activityText(fields["question"]);
    const options = askOptions(fields["options"]);
    const recommended = arrayValues(fields["recommended"]);
    const deadline = fields["deadline"] === null ? null : millis(fields["deadline"]);
    if (
      !askId ||
      !mode ||
      !question ||
      !options ||
      !recommended ||
      recommended.length > MAX_ASK_OPTIONS ||
      !recommended.every((label) => typeof label === "string" && activityText(label)) ||
      deadline === undefined
    )
      return undefined;
    const from = asObject(fields["origin"]);
    const id = from && text(from["id"]);
    const address = from && text(from["origin"]);
    if ("origin" in fields && (!from || !exactKeys(from, ["id", "origin"]) || !id || !address))
      return undefined;
    return {
      kind,
      clientId,
      submissionId,
      callId,
      askId,
      mode,
      question,
      options,
      recommended: recommended as readonly string[],
      deadline,
      ...(id && address ? { origin: { id, origin: address } } : {}),
    };
  }
  if (kind === "ask.resolved" && exactKeys(fields, [...ids, "askId", "outcome"])) {
    const askId = text(fields["askId"]);
    const outcome = oneOf(fields["outcome"], ASK_OUTCOMES);
    return askId && outcome ? { kind, clientId, submissionId, callId, askId, outcome } : undefined;
  }
  if (
    kind === "job.updated" &&
    exactKeys(fields, [
      ...ids,
      "jobId",
      "label",
      "status",
      "startedAt",
      "endedAt",
      "exitCode",
      "signal",
      "outputBytes",
      "tail",
    ])
  ) {
    const jobId = text(fields["jobId"]);
    const label = activityText(fields["label"]);
    const status = oneOf(fields["status"], JOB_STATUSES);
    const startedAt = millis(fields["startedAt"]);
    const endedAt = fields["endedAt"] === null ? null : millis(fields["endedAt"]);
    const exitCode = fields["exitCode"];
    const signal = fields["signal"] === null ? null : text(fields["signal"]);
    const outputBytes = millis(fields["outputBytes"]);
    const tail = fields["tail"];
    if (
      !jobId ||
      !label ||
      !status ||
      startedAt === undefined ||
      endedAt === undefined ||
      (exitCode !== null && (typeof exitCode !== "number" || !Number.isSafeInteger(exitCode))) ||
      signal === undefined ||
      outputBytes === undefined ||
      typeof tail !== "string" ||
      tail.length > MAX_ACTIVITY_TEXT
    )
      return undefined;
    return {
      kind,
      clientId,
      submissionId,
      callId,
      jobId,
      label,
      status,
      startedAt,
      endedAt,
      exitCode,
      signal,
      outputBytes,
      tail,
    };
  }
  if (kind === "tool.elapsed" && exactKeys(fields, [...ids, "elapsedMs"])) {
    const elapsedMs = millis(fields["elapsedMs"]);
    return elapsedMs === undefined
      ? undefined
      : { kind, clientId, submissionId, callId, elapsedMs };
  }
  if (kind === "tool.finished" && exactKeys(fields, [...ids, "elapsedMs", "outcome"])) {
    const elapsedMs = millis(fields["elapsedMs"]);
    const outcome = oneOf(fields["outcome"], ["completed", "failed", "denied", "stopped"] as const);
    return elapsedMs !== undefined && outcome
      ? { kind, clientId, submissionId, callId, elapsedMs, outcome }
      : undefined;
  }
  return undefined;
}

/** Whether an event is observational activity that never alters the lifecycle projection. */
export function isActivity(event: LifecycleEvent): event is ActivityEvent {
  return (
    event.kind === "todo.updated" ||
    event.kind === "ask.requested" ||
    event.kind === "ask.resolved" ||
    event.kind === "job.updated" ||
    event.kind === "run.intent" ||
    event.kind === "tool.started" ||
    event.kind === "tool.elapsed" ||
    event.kind === "tool.finished"
  );
}

function lifecycleEvent(value: ControlValue | undefined): LifecycleEvent | undefined {
  const fields = asObject(value);
  if (!fields) return undefined;
  const kind = fields["kind"];
  if (typeof kind === "string" && /^(?:todo|run|tool|ask|job)\./u.test(kind))
    return activityEvent(kind, fields);
  const clientId = text(fields["clientId"]) ?? "";
  if (kind !== "stream.completed" && kind !== "runtime.quiescence" && !clientId) return undefined;
  if (
    kind === "submission.accepted" &&
    exactKeys(fields, ["kind", "clientId", "submissionId", "disposition", "execution"])
  ) {
    const submissionId = text(fields["submissionId"]);
    const disposition = oneOf(fields["disposition"], ["started", "queued", "handled"] as const);
    const execution = fields["execution"] === null ? null : executionIdentity(fields["execution"]);
    if (!submissionId || !disposition || execution === undefined) return undefined;
    if ((disposition === "handled") !== (execution === null)) return undefined;
    return { kind, clientId, submissionId, disposition, execution };
  }
  if (
    kind === "submission.started" &&
    exactKeys(fields, ["kind", "clientId", "submissionId", "execution"])
  ) {
    const submissionId = text(fields["submissionId"]);
    const execution = executionIdentity(fields["execution"]);
    return submissionId && execution ? { kind, clientId, submissionId, execution } : undefined;
  }
  if (
    (kind === "submission.removed" ||
      kind === "submission.suspended" ||
      kind === "submission.resumed") &&
    exactKeys(fields, ["kind", "clientId", "submissionId"])
  ) {
    const submissionId = text(fields["submissionId"]);
    return submissionId ? { kind, clientId, submissionId } : undefined;
  }
  if (
    kind === "approval.resolved" &&
    exactKeys(fields, ["kind", "approvalId", "clientId", "submissionId", "execution", "decision"])
  ) {
    const approvalId = text(fields["approvalId"]);
    const submissionId = text(fields["submissionId"]);
    const execution = executionIdentity(fields["execution"]);
    const decision = oneOf(fields["decision"], ["approved", "denied", "cancelled"] as const);
    return approvalId && submissionId && execution && decision
      ? { kind, approvalId, clientId, submissionId, execution, decision }
      : undefined;
  }
  if (
    kind === "submission.terminal" &&
    exactKeys(fields, ["kind", "clientId", "submissionId", "outcome"])
  ) {
    const submissionId = text(fields["submissionId"]);
    const outcome = oneOf(fields["outcome"], ["completed", "failed", "cancelled"] as const);
    return submissionId && outcome ? { kind, clientId, submissionId, outcome } : undefined;
  }
  if (kind === "stream.completed" && exactKeys(fields, ["kind", "execution"])) {
    const execution = executionIdentity(fields["execution"]);
    return execution ? { kind, execution } : undefined;
  }
  if (
    kind === "approval.waiting" &&
    exactKeys(fields, ["kind", "approvalId", "clientId", "submissionId", "execution"])
  ) {
    const approvalId = text(fields["approvalId"]);
    const submissionId = text(fields["submissionId"]);
    const execution = executionIdentity(fields["execution"]);
    return approvalId && submissionId && execution
      ? { kind, approvalId, clientId, submissionId, execution }
      : undefined;
  }
  if (kind === "runtime.quiescence" && exactKeys(fields, ["kind", "state"])) {
    const state = oneOf(fields["state"], ["active", "quiescent"] as const);
    return state ? { kind, state } : undefined;
  }
  return undefined;
}

/** Decodes one event frame for projections that read activity without replaying lifecycle state. */
export function decodeEventEnvelope(frame: Uint8Array): EventEnvelope | undefined {
  try {
    return eventEnvelope(parseControlFrame(frame).value);
  } catch {
    return undefined;
  }
}

function eventEnvelope(value: ControlValue | undefined): EventEnvelope | undefined {
  const fields = asObject(value);
  if (!fields || !exactKeys(fields, ["kind", "version", "identity", "cursor", "event"]))
    return undefined;
  const frameKind = fields["kind"];
  const frameVersion = version(fields["version"]);
  const identity = historyIdentity(fields["identity"]);
  const cursor = decimalCursor(fields["cursor"]);
  const event = lifecycleEvent(fields["event"]);
  return frameKind === "event" && frameVersion && identity && cursor && event
    ? { kind: "event", version: frameVersion, identity, cursor, event }
    : undefined;
}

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
