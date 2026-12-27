import {
  isControlArray,
  parseControlFrame,
  type ControlObject,
  type ControlValue,
} from "./session-contract.ts";
import type { ExecutionIdentity } from "./handshake-contract.ts";
import {
  MAX_ACTIVITY_TEXT,
  type EventHistoryIdentity,
  type EventProtocolVersion,
  type TodoItem,
  type TodoPhase,
  JOB_STATUSES,
  ASK_MODES,
  ASK_OUTCOMES,
  type AskOption,
  type ActivityEvent,
  type LifecycleEvent,
  type EventEnvelope,
  type ReplayResult,
} from "./event-contract.ts";

const MAX_CURSOR_DIGITS = 128;
const MAX_IDENTIFIER_LENGTH = 256;

const MAX_TODO_PHASES = 64;
const MAX_TODO_ITEMS = 256;

const MAX_ASK_OPTIONS = 16;

export function arrayValues(value: ControlValue | undefined): readonly ControlValue[] | undefined {
  return Array.isArray(value) ? value : undefined;
}

export function asObject(value: ControlValue | undefined): ControlObject | undefined {
  if (value === undefined || value === null || typeof value !== "object" || isControlArray(value))
    return undefined;
  return value;
}

export function exactKeys(value: ControlObject, keys: readonly string[]): boolean {
  return (
    Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key))
  );
}

export function text(value: ControlValue | undefined): string | undefined {
  return typeof value === "string" &&
    value.trim().length > 0 &&
    value.length <= MAX_IDENTIFIER_LENGTH
    ? value
    : undefined;
}

export function oneOf<const T extends readonly string[]>(
  value: ControlValue | undefined,
  values: T,
): T[number] | undefined {
  return typeof value === "string" && values.some((candidate) => candidate === value)
    ? value
    : undefined;
}

export function decimalCursor(value: ControlValue | undefined): string | undefined {
  return typeof value === "string" &&
    value.length <= MAX_CURSOR_DIGITS &&
    /^(?:0|[1-9]\d*)$/u.test(value)
    ? value
    : undefined;
}

export function version(value: ControlValue | undefined): EventProtocolVersion | undefined {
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

export function historyIdentity(value: ControlValue | undefined): EventHistoryIdentity | undefined {
  const fields = asObject(value);
  if (!fields || !exactKeys(fields, ["runtimeId", "historyId", "sessionId"])) return undefined;
  const runtimeId = text(fields["runtimeId"]);
  const historyId = text(fields["historyId"]);
  const sessionId = text(fields["sessionId"]);
  return runtimeId && historyId && sessionId ? { runtimeId, historyId, sessionId } : undefined;
}

export function executionIdentity(value: ControlValue | undefined): ExecutionIdentity | undefined {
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

export function sameIdentity(left: EventHistoryIdentity, right: EventHistoryIdentity): boolean {
  return (
    left.runtimeId === right.runtimeId &&
    left.historyId === right.historyId &&
    left.sessionId === right.sessionId
  );
}

export function identityMismatch(
  left: EventHistoryIdentity,
  right: EventHistoryIdentity,
): Extract<ReplayResult, { status: "repair-required" }>["reason"] | undefined {
  if (left.runtimeId !== right.runtimeId) return "runtime-mismatch";
  if (left.historyId !== right.historyId) return "history-mismatch";
  if (left.sessionId !== right.sessionId) return "session-mismatch";
  return undefined;
}

export function sameExecution(left: ExecutionIdentity, right: ExecutionIdentity): boolean {
  return (
    left.profileId === right.profileId &&
    left.runId === right.runId &&
    left.generation === right.generation &&
    left.configRevision === right.configRevision
  );
}

export function sameOptionalExecution(
  left: ExecutionIdentity | null,
  right: ExecutionIdentity | null,
): boolean {
  return left === null ? right === null : right !== null && sameExecution(left, right);
}

export function executionKey(value: ExecutionIdentity): string {
  return JSON.stringify([value.profileId, value.runId, value.generation, value.configRevision]);
}

export function submissionKey(value: {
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

/** Also validates a todo list received outside an event frame, e.g. in a session snapshot. */
export function parseTodoPhases(value: ControlValue | undefined): readonly TodoPhase[] | undefined {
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

/** Validates one waiting question received outside an event frame, e.g. in a session snapshot. */
export function parseAskRequest(
  value: ControlValue | undefined,
): Extract<ActivityEvent, { kind: "ask.requested" }> | undefined {
  const fields = asObject(value);
  const event = fields ? activityEvent(fields["kind"], fields) : undefined;
  return event?.kind === "ask.requested" ? event : undefined;
}

/** Validates one background job received outside an event frame, e.g. in a session snapshot. */
export function parseJobSnapshot(
  value: ControlValue | undefined,
):
  | Omit<Extract<ActivityEvent, { kind: "job.updated" }>, "kind" | "clientId" | "submissionId">
  | undefined {
  const fields = asObject(value);
  const event = fields
    ? activityEvent("job.updated", {
        ...fields,
        kind: "job.updated",
        clientId: "-",
        submissionId: "-",
      })
    : undefined;
  if (event?.kind !== "job.updated") return undefined;
  const { kind: _kind, clientId: _client, submissionId: _submission, ...job } = event;
  return job;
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
    const phases = parseTodoPhases(fields["phases"]);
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
      ...("change" in fields ? ["change"] : []),
      ...("timeoutAnswersNothing" in fields ? ["timeoutAnswersNothing"] : []),
    ])
  ) {
    const askId = text(fields["askId"]);
    const mode = oneOf(fields["mode"], ASK_MODES);
    const question = activityText(fields["question"]);
    const options = askOptions(fields["options"]);
    const recommended = arrayValues(fields["recommended"]);
    const labels = recommended?.filter(
      (label): label is string => typeof label === "string" && !!activityText(label),
    );
    const deadline = fields["deadline"] === null ? null : millis(fields["deadline"]);
    if (
      !askId ||
      !mode ||
      !question ||
      !options ||
      !recommended ||
      !labels ||
      recommended.length > MAX_ASK_OPTIONS ||
      labels.length !== recommended.length ||
      deadline === undefined
    )
      return undefined;
    const from = asObject(fields["origin"]);
    const id = from && text(from["id"]);
    const address = from && text(from["origin"]);
    if ("origin" in fields && (!from || !exactKeys(from, ["id", "origin"]) || !id || !address))
      return undefined;
    const edit = asObject(fields["change"]);
    const key = edit && text(edit["key"]);
    const value = edit && activityText(edit["value"]);
    if ("change" in fields && (!edit || !exactKeys(edit, ["key", "value"]) || !key || !value))
      return undefined;
    // Present only as `true`: any other value is a malformed question, as a malformed origin is.
    const unanswered = fields["timeoutAnswersNothing"];
    if ("timeoutAnswersNothing" in fields && unanswered !== true) return undefined;
    return {
      kind,
      clientId,
      submissionId,
      callId,
      askId,
      mode,
      question,
      options,
      recommended: labels,
      deadline,
      ...(id && address ? { origin: { id, origin: address } } : {}),
      ...(key && value ? { change: { key, value } } : {}),
      ...(unanswered === true ? { timeoutAnswersNothing: true as const } : {}),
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
  if (
    kind === "tool.elapsed" &&
    exactKeys(fields, [...ids, "elapsedMs", ...("tail" in fields ? ["tail"] : [])])
  ) {
    const elapsedMs = millis(fields["elapsedMs"]);
    const tail = fields["tail"];
    if (elapsedMs === undefined) return undefined;
    if (tail === undefined) return { kind, clientId, submissionId, callId, elapsedMs };
    return typeof tail === "string" && tail.length <= MAX_ACTIVITY_TEXT
      ? { kind, clientId, submissionId, callId, elapsedMs, tail }
      : undefined;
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

export function eventEnvelope(value: ControlValue | undefined): EventEnvelope | undefined {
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
