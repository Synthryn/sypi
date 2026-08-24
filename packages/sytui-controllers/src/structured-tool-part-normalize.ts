import {
  ControllerInputError,
  describeCause,
  failure,
  invalidInput,
  success,
  type ControllerResult,
} from "./shared.ts";
import type { StructuredToolPart, StructuredToolPartStatus } from "./structured-tool-parts.ts";

export interface StructuredToolPartNormalizationLimits {
  readonly maxParts: number;
  readonly maxIdLength: number;
  readonly maxAttemptTokenLength: number;
  readonly maxTextLength: number;
}

interface NormalizedCommon {
  readonly id: string;
  readonly messageId: string;
  readonly callId: string;
  readonly status: StructuredToolPartStatus;
  readonly attemptToken?: string;
  readonly title?: string;
  readonly toolName?: string;
  readonly parentCallId?: string;
  readonly background?: boolean;
  readonly expanded?: boolean;
  readonly error?: string;
}

export function normalizeInitialStructuredToolParts(
  parts: unknown,
  limits: StructuredToolPartNormalizationLimits,
): StructuredToolPart[] {
  if (parts === undefined) return [];
  if (!Array.isArray(parts)) throw malformedInitialParts("not-an-array");
  let length: number;
  try {
    length = parts.length;
  } catch (cause: unknown) {
    throw malformedInitialParts(cause);
  }
  if (!Number.isSafeInteger(length) || length > limits.maxParts) {
    throw new ControllerInputError(
      `at most ${String(limits.maxParts)} structured tool parts are supported`,
    );
  }
  const result: StructuredToolPart[] = [];
  const ids = new Set<string>();
  for (let index = 0; index < length; index += 1) {
    let part: unknown;
    try {
      part = parts[index];
    } catch (cause: unknown) {
      throw malformedInitialParts(cause);
    }
    const normalized = normalizeStructuredToolPart(part, limits);
    if (!normalized.ok)
      throw new ControllerInputError("structured tool parts must be bounded records");
    if (ids.has(normalized.value.id))
      throw new ControllerInputError("structured tool part IDs must be unique");
    ids.add(normalized.value.id);
    result.push(normalized.value);
  }
  return result;
}

export function normalizeStructuredToolPart(
  part: unknown,
  limits: StructuredToolPartNormalizationLimits,
): ControllerResult<StructuredToolPart> {
  if (!isRecord(part)) return malformedPartResult();
  try {
    const id = part.id;
    const messageId = part.messageId;
    const callId = part.callId;
    const status = part.status;
    const kind = part.kind;
    const attemptToken = part.attemptToken;
    const title = part.title;
    const toolName = part.toolName;
    const parentCallId = part.parentCallId;
    const background = part.background;
    const expanded = part.expanded;
    const error = part.error;
    if (
      !isIdentifier(id, limits.maxIdLength) ||
      !isIdentifier(messageId, limits.maxIdLength) ||
      !isIdentifier(callId, limits.maxIdLength) ||
      !isStatus(status) ||
      !optionalIdentifier(attemptToken, limits.maxAttemptTokenLength) ||
      !optionalText(title, limits.maxTextLength) ||
      !optionalText(toolName, limits.maxTextLength) ||
      !optionalIdentifier(parentCallId, limits.maxIdLength) ||
      !optionalBoolean(background) ||
      !optionalBoolean(expanded) ||
      !optionalText(error, limits.maxTextLength) ||
      typeof kind !== "string"
    ) {
      return malformedPartResult();
    }
    const common: NormalizedCommon = {
      id,
      messageId,
      callId,
      status,
      ...(attemptToken === undefined ? {} : { attemptToken }),
      ...(title === undefined ? {} : { title }),
      ...(toolName === undefined ? {} : { toolName }),
      ...(parentCallId === undefined ? {} : { parentCallId }),
      ...(background === undefined ? {} : { background }),
      ...(expanded === undefined ? {} : { expanded }),
      ...(error === undefined ? {} : { error }),
    };
    switch (kind) {
      case "input":
        return textPart(common, kind, part.input, "input", limits.maxTextLength);
      case "output":
        return textPart(common, kind, part.output, "output", limits.maxTextLength);
      case "error":
        return boundedText(error, limits.maxTextLength)
          ? success(Object.freeze({ ...common, kind, error }))
          : malformedPartResult();
      case "progress":
        return progressPart(common, kind, part.progress, part.detail, limits.maxTextLength);
      case "tool-hint":
        return textPart(common, kind, part.hint, "hint", limits.maxTextLength);
      default:
        return malformedPartResult();
    }
  } catch (cause: unknown) {
    return failure(
      invalidInput(
        "toolPart.part",
        `accessor:${describeCause(cause)}`,
        "bounded structured tool-part fields",
      ),
    );
  }
}

function textPart(
  common: NormalizedCommon,
  kind: "input" | "output" | "tool-hint",
  value: unknown,
  key: "input" | "output" | "hint",
  maxLength: number,
): ControllerResult<StructuredToolPart> {
  if (!boundedText(value, maxLength)) return malformedPartResult();
  if (kind === "input" && key === "input")
    return success(Object.freeze({ ...common, kind, input: value }));
  if (kind === "output" && key === "output")
    return success(Object.freeze({ ...common, kind, output: value }));
  return success(Object.freeze({ ...common, kind: "tool-hint", hint: value }));
}

function progressPart(
  common: NormalizedCommon,
  kind: "progress",
  progress: unknown,
  detail: unknown,
  maxLength: number,
): ControllerResult<StructuredToolPart> {
  if (
    typeof progress !== "number" ||
    !Number.isFinite(progress) ||
    progress < 0 ||
    progress > 1 ||
    !optionalText(detail, maxLength)
  ) {
    return malformedPartResult();
  }
  return success(
    Object.freeze({
      ...common,
      kind,
      progress,
      ...(detail === undefined ? {} : { detail }),
    }),
  );
}

function malformedPartResult(): ControllerResult<StructuredToolPart> {
  return failure(
    invalidInput(
      "toolPart.part",
      "unbounded or malformed part",
      "bounded structured tool-part fields",
    ),
  );
}

function malformedInitialParts(cause: unknown): ControllerInputError {
  return new ControllerInputError(`structured tool parts are malformed (${describeCause(cause)})`);
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStatus(value: unknown): value is StructuredToolPartStatus {
  return (
    value === "queued" ||
    value === "running" ||
    value === "completed" ||
    value === "failed" ||
    value === "cancelled"
  );
}

function isIdentifier(value: unknown, maxLength: number): value is string {
  if (typeof value !== "string" || value.length === 0 || value.length > maxLength) return false;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || code === 0x7f) return false;
  }
  return true;
}

function optionalIdentifier(value: unknown, maxLength: number): value is string | undefined {
  return value === undefined || isIdentifier(value, maxLength);
}

function boundedText(value: unknown, maxLength: number): value is string {
  return typeof value === "string" && value.length <= maxLength;
}

function optionalText(value: unknown, maxLength: number): value is string | undefined {
  return value === undefined || boundedText(value, maxLength);
}

function optionalBoolean(value: unknown): value is boolean | undefined {
  return value === undefined || typeof value === "boolean";
}
