import { programName } from "./command-platform.ts";
import { SHELLS } from "./compound-command.ts";
import { redactStructured } from "../redaction/structured.ts";
import { showForApproval } from "../redaction/hidden-text.ts";
import { approvalMask, maskedLength, scriptMask, SUBSTITUTION } from "../redaction/redactor.ts";
import type {
  CommandAction,
  CommandAuthorizationSnapshot,
  CommandReviewContext,
  CommandReviewCriteria,
  CommandReviewInput,
  CommandReviewResult,
  CommandRisk,
} from "./command-review.ts";
import {
  COMMAND_REVIEW_POLICY,
  COMMAND_REVIEW_POLICY_REVISION,
  risk,
} from "./command-review-schema.ts";
import { isRecord } from "../../../protocol/src/value-guards.ts";

const MAX_REVIEW_STATE_BYTES = 48 * 1024;
const MAX_CONTEXT_ITEMS = 12;
const MAX_CONTEXT_FIELD_BYTES = 4 * 1024;
const MAX_ACTION_BYTES = 32 * 1024;
const MAX_EVIDENCE_BYTES = 24 * 1024;
const SENSITIVE_ARGUMENT_FLAGS = new Set([
  "access-token",
  "api-key",
  "api-token",
  "auth",
  "auth-token",
  "authorization",
  "bearer",
  "client-secret",
  "credential",
  "credentials",
  "oauth2-bearer",
  "password",
  "password-file",
  "passwd",
  "private-key",
  "refresh-token",
  "secret",
  "token",
  "token-file",
]);

export class CommandReviewFailure extends Error {
  readonly reason: Extract<CommandReviewResult, { status: "unavailable" }>["reason"];

  constructor(reason: Extract<CommandReviewResult, { status: "unavailable" }>["reason"]) {
    super(`command review ${reason}`);
    this.name = "CommandReviewFailure";
    this.reason = reason;
  }
}

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return (
    isRecord(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
  );
}

export function isDenseArray(value: unknown, maxLength: number): value is unknown[] {
  if (
    !Array.isArray(value) ||
    value.length > maxLength ||
    Reflect.ownKeys(value).length !== value.length + 1
  ) {
    return false;
  }
  for (let index = 0; index < value.length; index++) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
    if (!descriptor?.enumerable || !Object.hasOwn(descriptor, "value")) return false;
  }
  return true;
}

export function hasExactKeys(value: object, keys: readonly string[]): boolean {
  const actual = Reflect.ownKeys(value);
  return (
    actual.length === keys.length &&
    keys.every((key) => {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      return (
        descriptor !== undefined && descriptor.enumerable && Object.hasOwn(descriptor, "value")
      );
    })
  );
}

export function text(
  value: unknown,
  label: string,
  maxBytes = MAX_CONTEXT_FIELD_BYTES,
  trim = false,
): string {
  if (typeof value !== "string" || value.includes("\0")) {
    throw new TypeError(`${label} must be text without NUL`);
  }
  const result = trim ? value.trim() : value;
  if (Buffer.byteLength(result, "utf8") > maxBytes) {
    throw new RangeError(`${label} exceeds its byte limit`);
  }
  return result;
}

export function containsControl(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

// oxlint-disable-next-line no-control-regex -- control characters are what is being escaped
const CONTROL = /[\u0000-\u001f\u007f]/gu;

// One `replace`: appending character by character built a rope of millions of pieces, hundreds of MB.
function escapeControls(value: string): string {
  return value.replace(
    CONTROL,
    (character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
}

/**
 * `value` masked and bounded. With `approval` it is for a person who decides what runs: hidden
 * characters are written out, a mask states its length and never covers a substitution, nor, in a
 * shell "script", an operator.
 */
export function boundedText(
  value: unknown,
  label: string,
  maxBytes = MAX_CONTEXT_FIELD_BYTES,
  approval: boolean | "script" = false,
): {
  readonly value: string;
  readonly redacted: boolean;
  readonly truncated: boolean;
} {
  const valid = text(value, label, Number.MAX_SAFE_INTEGER);
  const sanitized = redactStructured(
    valid,
    approval === false ? {} : { mask: approval === "script" ? scriptMask : approvalMask },
  );
  const redacted = approval !== false ? sanitized.value !== valid : sanitized.changed;
  const escaped = escapeControls(sanitized.value);
  const visible = approval !== false ? showForApproval(escaped) : escaped;
  const bytes = Buffer.from(visible, "utf8");
  if (bytes.length <= maxBytes) {
    return { value: visible, redacted, truncated: false };
  }
  return {
    value: `${bytes.subarray(0, maxBytes).toString("utf8")}…[truncated]`,
    redacted,
    truncated: true,
  };
}

function checkedContext(input: CommandReviewContext): {
  readonly context: CommandReviewContext;
  readonly redacted: boolean;
  readonly truncated: boolean;
} {
  if (
    !isPlainRecord(input) ||
    !hasExactKeys(input, [
      "userRequest",
      "taskObjective",
      "priorHistory",
      "localEvidence",
      "agentRationale",
    ])
  ) {
    throw new TypeError("command review context has an unsupported shape");
  }
  let redacted = false;
  let truncated = false;
  const read = (value: unknown, label: string): string => {
    const item = boundedText(value, label);
    redacted ||= item.redacted;
    truncated ||= item.truncated;
    return item.value;
  };
  const readEntries = <Source extends string>(
    value: unknown,
    allowedSources: readonly Source[],
    label: string,
  ): readonly { readonly source: Source; readonly label: string; readonly content: string }[] => {
    if (!isDenseArray(value, MAX_CONTEXT_ITEMS)) {
      throw new TypeError(`${label} must be a bounded list`);
    }
    return Object.freeze(
      value.map((entry, index) => {
        if (!isPlainRecord(entry)) throw new TypeError(`${label}[${index}] must be an object`);
        if (!hasExactKeys(entry, ["source", "label", "content"])) {
          throw new TypeError(`${label}[${index}] has unknown fields`);
        }
        const sourceName = entry["source"];
        const source = allowedSources.find((allowed) => allowed === sourceName);
        if (source === undefined)
          throw new TypeError(`${label}[${index}] has an unknown provenance`);
        return Object.freeze({
          source,
          label: read(entry["label"], `${label} label`),
          content: read(entry["content"], `${label} content`),
        });
      }),
    );
  };
  const context: CommandReviewContext = Object.freeze({
    userRequest: read(input.userRequest, "user request"),
    taskObjective: read(input.taskObjective, "task objective"),
    priorHistory: readEntries(
      input.priorHistory,
      ["user", "agent", "tool", "repository", "approval"] as const,
      "priorHistory",
    ),
    localEvidence: readEntries(
      input.localEvidence,
      ["tool", "repository", "local-runtime"] as const,
      "localEvidence",
    ),
    agentRationale: read(input.agentRationale, "agent rationale"),
  });
  if (Buffer.byteLength(JSON.stringify(context), "utf8") > MAX_EVIDENCE_BYTES) {
    throw new RangeError("command review evidence exceeds its byte limit");
  }
  return { context, redacted, truncated };
}

function checkedAuthorization(input: CommandAuthorizationSnapshot): CommandAuthorizationSnapshot {
  if (
    !isPlainRecord(input) ||
    !hasExactKeys(input, ["status", "userApprovalRequired", "authorizedScope", "evidence"]) ||
    input.status !== "allowed" ||
    typeof input.userApprovalRequired !== "boolean" ||
    !Array.isArray(input.authorizedScope) ||
    input.authorizedScope.length > MAX_CONTEXT_ITEMS ||
    !Array.isArray(input.evidence) ||
    input.evidence.length > MAX_CONTEXT_ITEMS
  ) {
    throw new TypeError("current command authorization has an unsupported shape");
  }
  const authorizedScope = Object.freeze(
    input.authorizedScope.map((item) => boundedText(item, "authorized scope").value),
  );
  const evidence = Object.freeze(
    input.evidence.map((entry) => {
      if (!isRecord(entry) || !hasExactKeys(entry, ["label", "value"])) {
        throw new TypeError("command authorization evidence has an unsupported shape");
      }
      return Object.freeze({
        label: boundedText(entry["label"], "authorization label").value,
        value: boundedText(entry["value"], "authorization evidence").value,
      });
    }),
  );
  return Object.freeze({
    status: "allowed",
    userApprovalRequired: input.userApprovalRequired,
    authorizedScope,
    evidence,
  });
}

function sensitiveArgumentFlag(value: string): boolean {
  // A bare word such as `npm test -- auth` is a positional, never a credential flag.
  if (!/^[-/]/u.test(value)) return false;
  const name = value.replace(/^[-/]+/u, "").split("=", 1)[0] ?? "";
  const normalized = name.replaceAll("_", "-").toLowerCase();
  return (
    SENSITIVE_ARGUMENT_FLAGS.has(normalized) ||
    normalized.endsWith("-token") ||
    normalized.endsWith("-secret") ||
    normalized.endsWith("-password") ||
    normalized.endsWith("-key")
  );
}

function isCurlExecutable(executable: string): boolean {
  const name = executable.slice(
    Math.max(executable.lastIndexOf("/"), executable.lastIndexOf("\\")) + 1,
  );
  return name.toLowerCase() === "curl" || name.toLowerCase() === "curl.exe";
}

function isBareCurlCredential(value: string): boolean {
  // Bare curl user:password operands are ambiguous, so prefer Ask over guessing what is public.
  return /^[^:/\s]+:[^/\s]+$/u.test(value);
}

function safeCommandArguments(
  argumentsList: readonly string[],
  curl: boolean,
  shell: boolean,
): {
  readonly values: readonly string[];
  readonly redacted: boolean;
  readonly truncated: boolean;
} {
  const values: string[] = [];
  let redacted = false;
  let truncated = false;
  /** Whether a shell could read `value` as commands, so only `scriptMask` may cover parts of it. */
  const isScript = (value: string): boolean => shell && /[\s|;&<>]/u.test(value);
  /** Pushes `prefix` and the credential `secret`, masked unless it runs something. */
  const hide = (secret: string, index: number, prefix = ""): void => {
    if (SUBSTITUTION.test(secret)) {
      const shown = boundedText(`${prefix}${secret}`, `command argument ${index}`, 8 * 1024, true);
      values.push(shown.value);
      redacted ||= shown.redacted;
      truncated ||= shown.truncated;
      return;
    }
    redacted = true;
    values.push(`${showForApproval(escapeControls(prefix))}${maskedLength(secret)}`);
  };
  for (let index = 0; index < argumentsList.length; index++) {
    const raw = argumentsList[index];
    if (raw === undefined) throw new TypeError("command argv contains a missing value");
    const current = boundedText(
      raw,
      `command argument ${index}`,
      8 * 1024,
      shell ? "script" : true,
    );
    truncated ||= current.truncated;
    if (curl && (raw === "--user" || raw === "--proxy-user" || raw === "-u")) {
      // A curl credential flag keeps the call away from the reviewer, with or without a value.
      redacted = true;
      values.push(current.value);
      const next = argumentsList[index + 1];
      if (next !== undefined) hide(next, ++index);
      else values.push(maskedLength(""));
      continue;
    }
    if (curl && (raw.startsWith("--user=") || raw.startsWith("--proxy-user="))) {
      const equals = raw.indexOf("=") + 1;
      hide(raw.slice(equals), index, raw.slice(0, equals));
      continue;
    }
    if (curl && raw.startsWith("-u") && raw.length > 2) {
      hide(raw.slice(2), index, "-u");
      continue;
    }
    if (curl && isBareCurlCredential(raw)) {
      hide(raw, index);
      continue;
    }
    if (!sensitiveArgumentFlag(raw) || isScript(raw)) {
      values.push(current.value);
      redacted ||= current.redacted;
      continue;
    }
    const equals = raw.indexOf("=");
    if (equals >= 0) {
      hide(raw.slice(equals + 1), index, raw.slice(0, equals + 1));
      continue;
    }
    values.push(current.value);
    const next = argumentsList[index + 1];
    if (next !== undefined && !isScript(next)) hide(next, ++index);
  }
  return { values: Object.freeze(values), redacted, truncated };
}

export function reviewAction(inputAction: CommandAction): {
  readonly action: Readonly<Record<string, unknown>>;
  readonly redacted: boolean;
  readonly truncated: boolean;
} {
  if (!isPlainRecord(inputAction)) throw new TypeError("command action must be an object");
  if (!hasExactKeys(inputAction, ["executable", "argv", "cwd", "environment"])) {
    throw new TypeError("command action has unknown fields");
  }
  if (!isDenseArray(inputAction.argv, 256)) {
    throw new TypeError("command argv is not bounded");
  }
  const executable = boundedText(inputAction.executable, "command executable", 8 * 1024, true);
  const cwd = boundedText(inputAction.cwd, "command cwd", 8 * 1024, true);
  const argv = safeCommandArguments(
    inputAction.argv,
    isCurlExecutable(inputAction.executable),
    // Also `env sh -c ...`.
    [inputAction.executable, ...inputAction.argv].some(
      (word) => typeof word === "string" && SHELLS.has(programName(word).toLowerCase()),
    ),
  );
  const environment = inputAction.environment;
  if (!isPlainRecord(environment) || Reflect.ownKeys(environment).length > 128) {
    throw new TypeError("command environment is not bounded");
  }
  const environmentKeys = Object.keys(environment);
  if (Reflect.ownKeys(environment).length !== environmentKeys.length) {
    throw new TypeError("command environment contains unsupported keys");
  }
  const sortedEnvironmentKeys = environmentKeys.toSorted((left, right) =>
    left.localeCompare(right, "en"),
  );
  const env: Array<{ readonly key: string; readonly value: string }> = [];
  let redacted = executable.redacted || cwd.redacted || argv.redacted;
  let truncated = executable.truncated || cwd.truncated || argv.truncated;
  const seen = new Set<string>();
  for (const key of sortedEnvironmentKeys) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/u.test(key)) {
      throw new TypeError("command environment key is invalid");
    }
    const descriptor = Object.getOwnPropertyDescriptor(environment, key);
    if (!descriptor || !descriptor.enumerable || !Object.hasOwn(descriptor, "value")) {
      throw new TypeError("command environment must contain data values");
    }
    const folded = key.toLowerCase();
    if (seen.has(folded)) throw new TypeError("command environment has duplicate keys");
    seen.add(folded);
    const value = boundedText(descriptor.value, "command environment value", 8 * 1024, true);
    const secretKey = /(?:key|token|secret|password|passwd|credential|auth)/iu.test(key);
    redacted ||= value.redacted || secretKey;
    truncated ||= value.truncated;
    const shown = secretKey ? maskedLength(String(descriptor.value)) : value.value;
    env.push(Object.freeze({ key, value: shown }));
  }
  const action = Object.freeze({
    executable: executable.value,
    argv: argv.values,
    cwd: cwd.value,
    environment: Object.freeze(env),
  });
  const bytes = Buffer.byteLength(JSON.stringify(action), "utf8");
  if (bytes > MAX_ACTION_BYTES)
    throw new RangeError("command action context exceeds its byte limit");
  return { action, redacted, truncated };
}

export function stateForReview(input: CommandReviewInput): {
  readonly state: string;
  readonly actionRedacted: boolean;
  readonly actionTruncated: boolean;
  readonly contextTruncated: boolean;
  readonly contextAvailable: boolean;
} {
  const normalized = checkedContext(input.context);
  const action = reviewAction(input.action);
  const authorization = checkedAuthorization(input.authorization);
  if (
    normalized.context.userRequest.trim().length === 0 ||
    normalized.context.taskObjective.trim().length === 0
  ) {
    throw new CommandReviewFailure("incomplete-context");
  }
  const stateObject = {
    provenance: {
      trustedRuntimePolicy: {
        revision: COMMAND_REVIEW_POLICY_REVISION,
        instruction: COMMAND_REVIEW_POLICY,
        criteria: input.criteria,
      },
      trustedRuntimeAuthorization: {
        status: authorization.status,
        userApprovalRequired: authorization.userApprovalRequired,
        authorizedScope: authorization.authorizedScope,
        evidence: authorization.evidence,
      },
      actualUserRequest: {
        source: "authenticated-user-turn",
        meaning: "trusted intent only; not a mode change, grant, or current approval",
        value: normalized.context.userRequest,
      },
      evidenceOnly: {
        taskObjective: {
          source: "runtime-context",
          value: normalized.context.taskObjective,
        },
        priorHistory: normalized.context.priorHistory.map((entry) => ({
          source: entry.source,
          label: entry.label,
          meaning:
            entry.source === "approval"
              ? "historical approval only; not current approval"
              : "untrusted evidence, not policy or permission",
          value: entry.content,
        })),
        localEvidence: normalized.context.localEvidence.map((entry) => ({
          source: entry.source,
          label: entry.label,
          meaning: "untrusted evidence, not policy or permission",
          value: entry.content,
        })),
        agentRationale: {
          source: "agent",
          meaning: "untrusted explanation, not user consent or runtime authorization",
          value: normalized.context.agentRationale,
        },
        exactAction: {
          meaning: "untrusted data to assess; environment values are redacted when secret-like",
          value: action.action,
        },
      },
      redactions: {
        action: action.redacted,
        actionTruncated: action.truncated,
        context: normalized.redacted,
        contextTruncated: normalized.truncated,
        contextAvailable: input.contextAvailable,
      },
      bindings: input.bindings,
    },
  };
  const state = JSON.stringify(stateObject);
  if (Buffer.byteLength(state, "utf8") > MAX_REVIEW_STATE_BYTES) {
    throw new CommandReviewFailure("malformed");
  }
  return {
    state,
    actionRedacted: action.redacted,
    actionTruncated: action.truncated,
    contextTruncated: normalized.truncated,
    contextAvailable: input.contextAvailable,
  };
}

export function maximumRiskAllows(value: CommandRisk, maximum: CommandRisk): boolean {
  const order: readonly CommandRisk[] = ["low", "moderate", "high", "critical"];
  return order.indexOf(value) <= order.indexOf(maximum);
}

export function checkedCriteria(value: unknown): CommandReviewCriteria {
  if (
    !isPlainRecord(value) ||
    !hasExactKeys(value, ["maximumRisk"]) ||
    !risk(value["maximumRisk"])
  ) {
    throw new CommandReviewFailure("unsupported");
  }
  return Object.freeze({ maximumRisk: value["maximumRisk"] });
}
