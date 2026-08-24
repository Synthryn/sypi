import type {
  SytuiApp,
  SytuiCloseReport,
  SytuiRunReceipt,
  SytuiStepReceipt,
  SytuiWriteReceipt,
  SytuiCloseIssue,
  SytuiCloseStep,
  SytuiInteractionReceipt,
  SytuiInteractionDispatchResult,
} from "./index.ts";
import { adaptPublicFailure } from "./error-boundary.ts";
import { sanitizeSytuiReceiptText, SytuiAppError } from "./errors.ts";
import { pointerAxis } from "./pointer-metadata.ts";
import { adaptInputTextCompositionFields } from "./receipt-composition-boundary.ts";
import { adaptInputMouseEvent } from "./receipt-pointer-boundary.ts";
import { adaptPointerIdentity } from "./receipt-pointer-contract.ts";
import { isTerminatingRunSignal, PUBLIC_RUN_SIGNAL_VALUES } from "./run-signal-boundary.ts";

const MAX_PUBLIC_RECEIPT_ITEMS = 65_536;
const MAX_PUBLIC_ARGUMENTS = 1_024;
const MAX_PUBLIC_STRING_LENGTH = 1_048_576;
const MAX_PUBLIC_ERROR_ITEMS = 256;
const MAX_PUBLIC_SEQUENCE_ITEMS = 512;
const MAX_PUBLIC_PATH_ITEMS = 256;
const MAX_PUBLIC_MODIFIERS = 4;
const MAX_PUBLIC_POINTER_COORDINATE = 1_000_000;
const PUBLIC_ERROR_CODE_FALLBACK = "SYTUI_APP_FAILURE";
const PUBLIC_ERROR_TEXT_FALLBACK = "unknown interaction diagnostic";
const PUBLIC_ERROR_REMEDY_FALLBACK = "review the interaction error and try again";
const INTERACTION_ERROR_CODES = [
  "interaction-command-conflict",
  "interaction-command-invalid",
  "interaction-command-missing",
  "interaction-event-failed",
  "interaction-focus-invalid",
  "interaction-hit-test-invalid",
  "interaction-limit-exceeded",
  "interaction-modal-invalid",
  "interaction-pointer-invalid",
  "interaction-target-invalid",
] as const;

type PublicInputEvent = SytuiStepReceipt["input"]["events"][number];
type PublicInputKeyEvent = Extract<PublicInputEvent, { readonly type: "key" }>;
type PublicCommandInvocation = NonNullable<SytuiInteractionReceipt["command"]>;
type PublicKeyboardOutcome = NonNullable<SytuiInteractionReceipt["keyboard"]>;
type PublicPointerOutcome = NonNullable<SytuiInteractionReceipt["pointer"]>;
type PublicEventDispatchResult = NonNullable<PublicKeyboardOutcome["event"]>;
type PublicKeyStroke = NonNullable<PublicCommandInvocation["sequence"]>[number];

type PublicAppSnapshot = SytuiApp<never>["snapshot"];
type PublicInteractionSnapshot = SytuiApp<never>["interaction"]["snapshot"];
type PublicInteractionError = Extract<
  SytuiInteractionDispatchResult,
  { readonly ok: false }
>["error"];
type PublicCommandArgument = PublicCommandInvocation["arguments"][string];

const RECEIPT_MOUSE_ADAPTERS = {
  adaptInputModifiers,
  optionalField,
  pointerCoordinate,
  pointerDelta,
  requiredEnum,
  requiredField,
} as const;

export function adaptAppSnapshot(value: unknown): PublicAppSnapshot {
  const snapshot = readRecord(value, "app snapshot");
  return Object.freeze({
    frameId: nullableString(requiredField(snapshot, "frameId"), "frameId"),
    framesWritten: nonNegativeInteger(requiredField(snapshot, "framesWritten"), "framesWritten"),
    inputEvents: nonNegativeInteger(requiredField(snapshot, "inputEvents"), "inputEvents"),
    state: requiredEnum(
      requiredField(snapshot, "state"),
      ["active", "closed", "closing", "failed", "new", "opening"] as const,
      "app state",
    ),
  });
}

export function adaptInteractionSnapshot(value: unknown): PublicInteractionSnapshot {
  const snapshot = readRecord(value, "interaction snapshot");
  return Object.freeze({
    focusedNodeId: nullableNodeId(requiredField(snapshot, "focusedNodeId"), "focused node id"),
    terminalFocused: requiredBoolean(
      requiredField(snapshot, "terminalFocused"),
      "terminal focused",
    ),
    viewport: adaptViewport(requiredField(snapshot, "viewport")),
  });
}

export function adaptInteractionDispatchResult(value: unknown): SytuiInteractionDispatchResult {
  const result = readRecord(value, "interaction result");
  const ok = requiredBoolean(requiredField(result, "ok"), "interaction result status");
  if (ok) {
    return Object.freeze({
      ok: true,
      value: adaptInteractionReceipt(requiredField(result, "value")),
    });
  }
  return Object.freeze({
    ok: false,
    error: adaptInteractionError(requiredField(result, "error")),
  });
}

function adaptInteractionError(value: unknown): PublicInteractionError {
  const error = readRecord(value, "interaction error");
  return Object.freeze({
    code: canonicalErrorCode(requiredField(error, "code")),
    operation: canonicalErrorText(
      requiredField(error, "operation"),
      PUBLIC_ERROR_TEXT_FALLBACK,
      "interaction operation",
    ),
    expected: adaptErrorTextArray(requiredField(error, "expected"), "interaction expectations"),
    received: adaptErrorTextArray(requiredField(error, "received"), "interaction values"),
    remedy: canonicalErrorRemedy(requiredField(error, "remedy")),
    severity: "error",
    redacted: true,
  });
}

export function adaptRunReceipt(value: unknown): SytuiRunReceipt {
  const receipt = readRecord(value, "run receipt");
  const outcome = requiredEnum(
    requiredField(receipt, "outcome"),
    ["closed", "eof", "terminated", "unavailable"] as const,
    "run outcome",
  );
  const signal = requiredEnum(
    requiredField(receipt, "signal"),
    PUBLIC_RUN_SIGNAL_VALUES,
    "run signal",
  );
  if (outcome === "terminated" && !isTerminatingRunSignal(signal)) {
    throw new TypeError("terminated run must include a termination signal");
  }
  if (outcome !== "terminated" && isTerminatingRunSignal(signal)) {
    throw new TypeError("termination signal requires a terminated run");
  }
  return Object.freeze({
    close: adaptCloseReport(requiredField(receipt, "close")),
    error: adaptPublicFailure(requiredField(receipt, "error")),
    framesWritten: nonNegativeInteger(requiredField(receipt, "framesWritten"), "frames written"),
    inputEvents: nonNegativeInteger(requiredField(receipt, "inputEvents"), "input events"),
    outcome,
    signal,
    steps: nonNegativeInteger(requiredField(receipt, "steps"), "run steps"),
  });
}

export function adaptStepReceipt(value: unknown): SytuiStepReceipt {
  const receipt = readRecord(value, "step receipt");
  const input = readRecord(requiredField(receipt, "input"), "input receipt");
  return Object.freeze({
    input: Object.freeze({
      error: adaptPublicFailure(requiredField(input, "error")),
      events: adaptPublicArray(requiredField(input, "events"), adaptInputEvent, "input events"),
      outcome: requiredEnum(
        requiredField(input, "outcome"),
        ["eof", "events", "unavailable"] as const,
        "input outcome",
      ),
    }),
    output: nullableAdapt(requiredField(receipt, "output"), adaptWriteReceipt),
    events: adaptPublicArray(requiredField(receipt, "events"), adaptInteractionReceipt, "events"),
    outcome: requiredEnum(
      requiredField(receipt, "outcome"),
      ["eof", "events", "unavailable"] as const,
      "step outcome",
    ),
  });
}

export function adaptCloseReport(value: unknown): SytuiCloseReport {
  const report = readRecord(value, "close report");
  return Object.freeze({
    issues: adaptPublicArray(requiredField(report, "issues"), adaptCloseIssue, "close issues"),
    steps: adaptPublicArray(requiredField(report, "steps"), adaptCloseStep, "close steps"),
    finishedAtMs: nullableTimestamp(requiredField(report, "finishedAtMs"), "finished time"),
    outcome: requiredEnum(
      requiredField(report, "outcome"),
      ["closed", "failed", "uncertain"] as const,
      "close outcome",
    ),
    startedAtMs: nullableTimestamp(requiredField(report, "startedAtMs"), "started time"),
  });
}

export function adaptWriteReceipt(value: unknown): SytuiWriteReceipt {
  const receipt = readRecord(value, "write receipt");
  return Object.freeze({
    probeError: adaptPublicFailure(requiredField(receipt, "probeError")),
    probeReadiness: requiredEnum(
      requiredField(receipt, "probeReadiness"),
      ["failed", "not-requested", "quarantined", "ready"] as const,
      "probe readiness",
    ),
  });
}

function adaptCloseIssue(value: unknown): SytuiCloseIssue {
  const issue = readRecord(value, "close issue");
  return Object.freeze({
    error: adaptPublicFailure(requiredField(issue, "error")),
    outcome: requiredEnum(
      requiredField(issue, "outcome"),
      ["failed", "uncertain"] as const,
      "issue outcome",
    ),
    stage: requiredEnum(
      requiredField(issue, "stage"),
      ["handle", "probes", "session"] as const,
      "issue stage",
    ),
  });
}

function adaptCloseStep(value: unknown): SytuiCloseStep {
  const step = readRecord(value, "close step");
  return Object.freeze({
    outcome: requiredEnum(
      requiredField(step, "outcome"),
      ["completed", "failed", "skipped", "uncertain"] as const,
      "close step outcome",
    ),
    stage: requiredEnum(
      requiredField(step, "stage"),
      ["handle", "probes", "session"] as const,
      "close step stage",
    ),
  });
}

function adaptInteractionReceipt(value: unknown): SytuiInteractionReceipt {
  const receipt = readRecord(value, "interaction receipt");
  return Object.freeze({
    command: nullableAdapt(requiredField(receipt, "command"), adaptCommandInvocation),
    event: adaptInputEvent(requiredField(receipt, "event")),
    handled: requiredBoolean(requiredField(receipt, "handled"), "handled state"),
    keyboard: nullableAdapt(requiredField(receipt, "keyboard"), adaptKeyboardOutcome),
    pointer: nullableAdapt(requiredField(receipt, "pointer"), adaptPointerOutcome),
    route: requiredEnum(
      requiredField(receipt, "route"),
      ["focus", "ignored", "keyboard", "paste", "pointer", "resize", "text"] as const,
      "interaction route",
    ),
    targetId: nullableNodeId(requiredField(receipt, "targetId"), "interaction target id"),
    terminalFocused: requiredBoolean(
      requiredField(receipt, "terminalFocused"),
      "terminal focus state",
    ),
    viewport: adaptViewport(requiredField(receipt, "viewport")),
  });
}

function adaptCommandInvocation(value: unknown): PublicCommandInvocation {
  const command = readRecord(value, "command invocation");
  const key = optionalReceiptString(command, "key", "command key");
  const modifiers = optionalField(command, "modifiers");
  const sequence = optionalField(command, "sequence");
  const gesture = optionalField(command, "gesture");
  const button = optionalField(command, "button");
  const pointer = optionalField(command, "pointer");
  return Object.freeze({
    commandId: requiredReceiptString(requiredField(command, "commandId"), "command id"),
    actionId: nullableReceiptString(requiredField(command, "actionId"), "action id"),
    inputRoute: requiredEnum(
      requiredField(command, "inputRoute"),
      ["keyboard", "pointer", "programmatic"] as const,
      "command input route",
    ),
    targetId: nullableNodeId(requiredField(command, "targetId"), "command target id"),
    arguments: adaptCommandArguments(requiredField(command, "arguments")),
    ...(key === undefined ? {} : { key }),
    ...(modifiers === undefined
      ? {}
      : { modifiers: adaptCommandModifiers(modifiers, "command modifiers") }),
    ...(sequence === undefined
      ? {}
      : {
          sequence: adaptBoundedArray(
            sequence,
            adaptKeyStroke,
            "command sequence",
            MAX_PUBLIC_SEQUENCE_ITEMS,
          ),
        }),
    ...(gesture === undefined
      ? {}
      : {
          gesture: requiredEnum(
            gesture,
            ["activate", "context", "drag", "scroll"] as const,
            "command gesture",
          ),
        }),
    ...(button === undefined
      ? {}
      : {
          button: requiredEnum(
            button,
            ["auxiliary", "primary", "secondary", null] as const,
            "command button",
          ),
        }),
    ...(pointer === undefined ? {} : { pointer: adaptPointerMetadata(pointer, "command pointer") }),
  });
}

function adaptPointerMetadata(
  value: unknown,
  label: string,
): NonNullable<PublicCommandInvocation["pointer"]> {
  const pointer = readRecord(value, label);
  const phase = requiredEnum(
    requiredField(pointer, "phase"),
    ["cancel", "move", "press", "release", "wheel"] as const,
    `${label} phase`,
  );
  const deltaColumn = pointerDelta(requiredField(pointer, "deltaColumn"), `${label} column delta`);
  const deltaRow = pointerDelta(requiredField(pointer, "deltaRow"), `${label} row delta`);
  const axis = pointerAxis(deltaColumn, deltaRow);
  const suppliedAxis = optionalField(pointer, "axis");
  if (suppliedAxis !== undefined && suppliedAxis !== axis) {
    throw new TypeError(`invalid ${label} axis`);
  }
  return Object.freeze({
    phase,
    column: pointerCoordinate(requiredField(pointer, "column"), `${label} column`),
    row: pointerCoordinate(requiredField(pointer, "row"), `${label} row`),
    deltaColumn,
    deltaRow,
    modifiers: adaptCommandModifiers(requiredField(pointer, "modifiers"), `${label} modifiers`),
    ...adaptPointerIdentity(pointer, label),
    ...(phase === "wheel" ? { axis } : {}),
  });
}

function adaptCommandArguments(value: unknown): Readonly<Record<string, PublicCommandArgument>> {
  const argumentsRecord = readRecord(value, "command arguments");
  const keys = Object.keys(argumentsRecord);
  if (keys.length > MAX_PUBLIC_ARGUMENTS) throw new TypeError("too many command arguments");
  const entries: [string, PublicCommandArgument][] = [];
  for (const key of keys) {
    if (key.length > MAX_PUBLIC_STRING_LENGTH)
      throw new TypeError("command argument key is too long");
    const safeKey = sanitizeSytuiReceiptText(key, MAX_PUBLIC_STRING_LENGTH);
    if (entries.some(([entryKey]) => entryKey === safeKey))
      throw new TypeError("duplicate command argument key");
    entries.push([safeKey, requiredCommandArgument(requiredField(argumentsRecord, key))]);
  }
  return Object.freeze(Object.fromEntries(entries));
}

function requiredCommandArgument(value: unknown): PublicCommandArgument {
  if (typeof value === "string") {
    return sanitizeSytuiReceiptText(value, MAX_PUBLIC_STRING_LENGTH);
  }
  if (typeof value === "boolean") return value;
  if (value === null) return null;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  throw new TypeError("invalid command argument");
}

function adaptKeyStroke(value: unknown): PublicKeyStroke {
  const stroke = readRecord(value, "key stroke");
  const modifiers = optionalField(stroke, "modifiers");
  return Object.freeze({
    key: requiredReceiptString(requiredField(stroke, "key"), "stroke key"),
    ...(modifiers === undefined
      ? {}
      : { modifiers: adaptCommandModifiers(modifiers, "stroke modifiers") }),
  });
}

function adaptKeyboardOutcome(value: unknown): PublicKeyboardOutcome {
  const outcome = readRecord(value, "keyboard outcome");
  return Object.freeze({
    targetId: nullableNodeId(requiredField(outcome, "targetId"), "keyboard target id"),
    command: nullableAdapt(requiredField(outcome, "command"), adaptCommandInvocation),
    event: nullableAdapt(requiredField(outcome, "event"), adaptEventDispatchResult),
    handled: requiredBoolean(requiredField(outcome, "handled"), "keyboard handled state"),
  });
}

function adaptPointerOutcome(value: unknown): PublicPointerOutcome {
  const outcome = readRecord(value, "pointer outcome");
  return Object.freeze({
    targetId: nullableNodeId(requiredField(outcome, "targetId"), "pointer target id"),
    ownerId: nullableNodeId(requiredField(outcome, "ownerId"), "pointer owner id"),
    activated: requiredBoolean(requiredField(outcome, "activated"), "pointer activation"),
    cancelled: requiredBoolean(requiredField(outcome, "cancelled"), "pointer cancellation"),
    captured: requiredBoolean(requiredField(outcome, "captured"), "pointer capture"),
    event: nullableAdapt(requiredField(outcome, "event"), adaptEventDispatchResult),
  });
}

function adaptEventDispatchResult(value: unknown): PublicEventDispatchResult {
  const result = readRecord(value, "event dispatch result");
  const event = readRecord(requiredField(result, "event"), "event snapshot");
  return Object.freeze({
    event: Object.freeze({
      kind: requiredEnum(
        requiredField(event, "kind"),
        ["keyboard", "pointer", "programmatic", "wheel"] as const,
        "event kind",
      ),
      targetId: requiredNodeId(requiredField(event, "targetId"), "event target id"),
      currentTargetId: requiredNodeId(
        requiredField(event, "currentTargetId"),
        "event current target id",
      ),
      phase: requiredEnum(
        requiredField(event, "phase"),
        ["capture", "target", "bubble"] as const,
        "event phase",
      ),
      defaultPrevented: requiredBoolean(
        requiredField(event, "defaultPrevented"),
        "event default state",
      ),
      propagationStopped: requiredBoolean(
        requiredField(event, "propagationStopped"),
        "event propagation state",
      ),
      immediatePropagationStopped: requiredBoolean(
        requiredField(event, "immediatePropagationStopped"),
        "event immediate propagation state",
      ),
    }),
    path: adaptNodeIdArray(requiredField(result, "path"), "event path"),
  });
}

function adaptInputEvent(value: unknown): PublicInputEvent {
  const event = readRecord(value, "input event");
  const routeGeneration = requiredReceiptString(
    requiredField(event, "routeGeneration"),
    "input route generation",
  );
  const type = requiredEnum(
    requiredField(event, "type"),
    [
      "key",
      "text",
      "paste",
      "mouse",
      "focus",
      "reply",
      "control",
      "resize",
      "signal",
      "eof",
      "error",
    ] as const,
    "input event type",
  );
  switch (type) {
    case "key":
      return adaptInputKeyEvent(event, routeGeneration);
    case "text":
      return adaptInputTextEvent(event, routeGeneration);
    case "paste":
      return Object.freeze({
        routeGeneration,
        type,
        text: requiredString(requiredField(event, "text"), "paste text"),
      });
    case "mouse":
      return adaptInputMouseEvent(event, routeGeneration, RECEIPT_MOUSE_ADAPTERS);
    case "focus":
      return Object.freeze({
        routeGeneration,
        type,
        focused: requiredBoolean(requiredField(event, "focused"), "focus state"),
      });
    case "reply":
      return Object.freeze({
        routeGeneration,
        type,
        kind: requiredEnum(
          requiredField(event, "kind"),
          ["osc", "dcs", "apc", "csi", "ss3"] as const,
          "reply kind",
        ),
        command: requiredString(requiredField(event, "command"), "reply command"),
        payload: requiredString(requiredField(event, "payload"), "reply payload"),
      });
    case "control":
      return Object.freeze({
        routeGeneration,
        type,
        kind: requiredEnum(
          requiredField(event, "kind"),
          ["csi", "ss3", "osc", "dcs", "apc", "c0"] as const,
          "control kind",
        ),
        command: requiredString(requiredField(event, "command"), "control command"),
        recognized: requiredBoolean(requiredField(event, "recognized"), "control recognition"),
      });
    case "resize":
      return Object.freeze({
        routeGeneration,
        type,
        columns: positiveInteger(requiredField(event, "columns"), "resize columns"),
        rows: positiveInteger(requiredField(event, "rows"), "resize rows"),
      });
    case "signal":
      return Object.freeze({
        routeGeneration,
        type,
        signal: requiredEnum(
          requiredField(event, "signal"),
          ["interrupt", "terminate", "quit", "hangup", "suspend", "window-change"] as const,
          "signal",
        ),
      });
    case "eof":
      return Object.freeze({ routeGeneration, type });
    case "error":
      return adaptInputErrorEvent(event, routeGeneration);
  }
}

function adaptInputTextEvent(
  event: Record<string, unknown>,
  routeGeneration: string,
): PublicInputEvent {
  const sourceKeyEvent = optionalField(event, "sourceKeyEvent");
  const text = requiredString(requiredField(event, "text"), "text event text");
  const composition = adaptInputTextCompositionFields(event, text);
  return Object.freeze({
    routeGeneration,
    type: "text" as const,
    text,
    ...composition,
    ...(sourceKeyEvent === undefined ? {} : { sourceKeyEvent: adaptInputKeyEvent(sourceKeyEvent) }),
  });
}

function adaptInputErrorEvent(
  event: Record<string, unknown>,
  routeGeneration: string,
): PublicInputEvent {
  return Object.freeze({
    routeGeneration,
    type: "error" as const,
    code: requiredEnum(
      requiredField(event, "code"),
      [
        "SYTUI_INPUT_INVALID_TIMESTAMP",
        "SYTUI_INPUT_MALFORMED_UTF8",
        "SYTUI_INPUT_MALFORMED_CONTROL",
        "SYTUI_INPUT_SEQUENCE_TIMEOUT",
        "SYTUI_INPUT_LIMIT_EXCEEDED",
        "SYTUI_INPUT_ROUTE_TAIL_QUARANTINED",
        "SYTUI_INPUT_TRUNCATED",
      ] as const,
      "input error code",
    ),
    class: requiredEnum(
      requiredField(event, "class"),
      ["invalid-input", "resource-limit", "stale-generation"] as const,
      "input error class",
    ),
    terminalOutcome: requiredEnum(
      requiredField(event, "terminalOutcome"),
      ["rejected", "unavailable"] as const,
      "input terminal outcome",
    ),
    retryability: requiredEnum(
      requiredField(event, "retryability"),
      ["after-correction", "never"] as const,
      "input retryability",
    ),
    expected: adaptErrorTextArray(requiredField(event, "expected"), "input expectations"),
    received: adaptErrorTextArray(requiredField(event, "received"), "input values"),
    remedy: canonicalErrorRemedy(requiredField(event, "remedy")),
  });
}

function adaptInputKeyEvent(value: unknown, routeGeneration?: string): PublicInputKeyEvent {
  const event = readRecord(value, "key event");
  const generation =
    routeGeneration ??
    requiredString(requiredField(event, "routeGeneration"), "key route generation");
  const eventType = optionalField(event, "eventType");
  const shiftedKey = optionalField(event, "shiftedKey");
  const baseLayoutKey = optionalField(event, "baseLayoutKey");
  const text = optionalField(event, "text");
  return Object.freeze({
    routeGeneration: generation,
    type: requiredEnum(requiredField(event, "type"), ["key"] as const, "key event type"),
    key: requiredString(requiredField(event, "key"), "key value"),
    modifiers: adaptInputModifiers(requiredField(event, "modifiers"), "key modifiers"),
    ...(eventType === undefined
      ? {}
      : {
          eventType: requiredEnum(
            eventType,
            ["press", "repeat", "release"] as const,
            "key event type",
          ),
        }),
    ...(shiftedKey === undefined ? {} : { shiftedKey: requiredString(shiftedKey, "shifted key") }),
    ...(baseLayoutKey === undefined
      ? {}
      : { baseLayoutKey: requiredString(baseLayoutKey, "base layout key") }),
    ...(text === undefined ? {} : { text: requiredString(text, "key text") }),
  });
}

function adaptViewport(value: unknown): PublicInteractionSnapshot["viewport"] {
  if (value === null) return null;
  const viewport = readRecord(value, "viewport");
  return Object.freeze({
    columns: positiveInteger(requiredField(viewport, "columns"), "viewport columns"),
    rows: positiveInteger(requiredField(viewport, "rows"), "viewport rows"),
  });
}

export function adaptPublicArray<Value>(
  value: unknown,
  adapt: (value: unknown) => Value,
  label: string,
): readonly Value[] {
  return adaptBoundedArray(value, adapt, label, MAX_PUBLIC_RECEIPT_ITEMS);
}

function adaptBoundedArray<Value>(
  value: unknown,
  adapt: (value: unknown) => Value,
  label: string,
  maximum: number,
): readonly Value[] {
  const array = readArray(value, label, maximum);
  const output: Value[] = [];
  for (let index = 0; index < array.length; index += 1) {
    output.push(adapt(array[index]));
  }
  return Object.freeze(output);
}

function adaptErrorTextArray(value: unknown, label: string): readonly string[] {
  const array = readArray(value, label);
  if (array.length > MAX_PUBLIC_ERROR_ITEMS) throw new TypeError(`too many ${label}`);
  return adaptBoundedArray(
    array,
    (entry) => canonicalErrorText(entry, PUBLIC_ERROR_TEXT_FALLBACK, label),
    label,
    MAX_PUBLIC_ERROR_ITEMS,
  );
}

/**
 * Reuse SytuiAppError's bounded diagnostic sanitizer for nested host errors.
 * The input's redacted marker is deliberately ignored: this adapter owns the
 * marker on the returned snapshot and never treats caller data as trusted.
 */
function canonicalErrorCode(value: unknown): string {
  return isAllowed(value, INTERACTION_ERROR_CODES)
    ? value
    : new SytuiAppError({
        code: "",
        message: PUBLIC_ERROR_TEXT_FALLBACK,
        remedy: PUBLIC_ERROR_REMEDY_FALLBACK,
      }).code;
}

function canonicalErrorText(value: unknown, fallback: string, label: string): string {
  const error = new SytuiAppError({
    code: PUBLIC_ERROR_CODE_FALLBACK,
    message: typeof value === "string" ? value : "",
    remedy: PUBLIC_ERROR_REMEDY_FALLBACK,
  });
  return error.message === "unexpected application failure" && value !== error.message
    ? fallback
    : error.message || `${label} unavailable`;
}

function canonicalErrorRemedy(value: unknown): string {
  const error = new SytuiAppError({
    code: PUBLIC_ERROR_CODE_FALLBACK,
    message: PUBLIC_ERROR_TEXT_FALLBACK,
    remedy: typeof value === "string" ? value : "",
  });
  return error.remedy === "review the application error and try again" && value !== error.remedy
    ? PUBLIC_ERROR_REMEDY_FALLBACK
    : error.remedy || PUBLIC_ERROR_REMEDY_FALLBACK;
}

function adaptNodeIdArray(value: unknown, label: string): readonly bigint[] {
  return adaptBoundedArray(
    value,
    (entry) => requiredNodeId(entry, label),
    label,
    MAX_PUBLIC_PATH_ITEMS,
  );
}

function adaptInputModifiers(
  value: unknown,
  label: string,
): readonly ("shift" | "alt" | "ctrl" | "meta")[] {
  return adaptBoundedArray(
    value,
    (entry) => requiredEnum(entry, ["shift", "alt", "ctrl", "meta"] as const, label),
    label,
    MAX_PUBLIC_MODIFIERS,
  );
}

function adaptCommandModifiers(
  value: unknown,
  label: string,
): readonly ("alt" | "control" | "meta" | "shift")[] {
  const modifiers = readArray(value, label);
  if (modifiers.length > MAX_PUBLIC_MODIFIERS) throw new TypeError(`too many ${label}`);
  const output = adaptBoundedArray(
    modifiers,
    (entry) => requiredEnum(entry, ["alt", "control", "meta", "shift"] as const, label),
    label,
    MAX_PUBLIC_MODIFIERS,
  );
  if (new Set<string>(output).size !== output.length) throw new TypeError(`duplicate ${label}`);
  return output;
}

function nullableAdapt<Value>(value: unknown, adapt: (value: unknown) => Value): Value | null {
  return value === null ? null : adapt(value);
}

function readRecord(value: unknown, label: string): Record<string, unknown> {
  if (!isRecord(value) || Array.isArray(value)) throw new TypeError(`invalid ${label}`);
  return value;
}

function readArray(
  value: unknown,
  label: string,
  maximum = MAX_PUBLIC_RECEIPT_ITEMS,
): readonly unknown[] {
  if (!Array.isArray(value) || value.length > maximum) throw new TypeError(`invalid ${label}`);
  for (let index = 0; index < value.length; index += 1) {
    if (!Object.hasOwn(value, index)) throw new TypeError(`invalid ${label}`);
  }
  return value;
}

function requiredField(record: Record<string, unknown>, key: string): unknown {
  if (!Object.hasOwn(record, key)) throw new TypeError(`missing receipt field ${key}`);
  return record[key];
}

function optionalField(record: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(record, key) ? record[key] : undefined;
}

function requiredString(value: unknown, label: string): string {
  if (typeof value !== "string" || value.length > MAX_PUBLIC_STRING_LENGTH)
    throw new TypeError(`invalid ${label}`);
  return value;
}

function requiredReceiptString(value: unknown, label: string): string {
  return sanitizeSytuiReceiptText(requiredString(value, label), MAX_PUBLIC_STRING_LENGTH);
}

function nullableString(value: unknown, label: string): string | null {
  return value === null ? null : requiredString(value, label);
}

function nullableReceiptString(value: unknown, label: string): string | null {
  return value === null ? null : requiredReceiptString(value, label);
}

function optionalReceiptString(
  record: Record<string, unknown>,
  key: string,
  label: string,
): string | undefined {
  const value = optionalField(record, key);
  return value === undefined ? undefined : requiredReceiptString(value, label);
}

function requiredBoolean(value: unknown, label: string): boolean {
  if (typeof value !== "boolean") throw new TypeError(`invalid ${label}`);
  return value;
}

function requiredEnum<Value extends string | number | null>(
  value: unknown,
  allowed: readonly Value[],
  label: string,
): Value {
  if (!isAllowed(value, allowed)) throw new TypeError(`invalid ${label}`);
  return value;
}

function isAllowed<Value extends string | number | null>(
  value: unknown,
  allowed: readonly Value[],
): value is Value {
  return allowed.some((candidate) => candidate === value);
}

function requiredNodeId(value: unknown, label: string): bigint {
  if (typeof value !== "bigint" || value < 0n) throw new TypeError(`invalid ${label}`);
  return value;
}

function nullableNodeId(value: unknown, label: string): bigint | null {
  return value === null ? null : requiredNodeId(value, label);
}

function safeInteger(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value))
    throw new TypeError(`invalid ${label}`);
  return value;
}

function nonNegativeInteger(value: unknown, label: string): number {
  const integer = safeInteger(value, label);
  if (integer < 0) throw new TypeError(`invalid ${label}`);
  return integer;
}

function positiveInteger(value: unknown, label: string): number {
  const integer = safeInteger(value, label);
  if (integer < 1) throw new TypeError(`invalid ${label}`);
  return integer;
}

function pointerCoordinate(value: unknown, label: string): number {
  const integer = safeInteger(value, label);
  if (integer < 0 || integer > MAX_PUBLIC_POINTER_COORDINATE)
    throw new TypeError(`invalid ${label}`);
  return integer;
}

function pointerDelta(value: unknown, label: string): number {
  const integer = safeInteger(value, label);
  if (Math.abs(integer) > MAX_PUBLIC_POINTER_COORDINATE) throw new TypeError(`invalid ${label}`);
  return integer;
}

function nullableTimestamp(value: unknown, label: string): number | null {
  if (value === null) return null;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0)
    throw new TypeError(`invalid ${label}`);
  return value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
